import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useAlertasPendientes } from '@/application/hooks/useAlertasPendientes'
import { useFuenteEstadoVivo } from '@/application/hooks/useEstadoVivo'
import { useEstadoVivoStore } from '@/application/stores/estadoVivoStore'
import type { AlertaTermica } from '@/domain/entities/AlertaTermica'
import { setAccessToken } from '@/infrastructure/api/apiClient'
import { instalarAdaptadorFalso } from '@/tests/ayudas'

/**
 * D6 (HU-23 esc. 3 / HU-32): otra sesión reconoce o atiende una alerta y el
 * backend emite `alerta_actualizada` tras el COMMIT. Este tablero, abierto,
 * debe quitarla de «Alertas pendientes (N)» y del contador del estado en vivo
 * sin recargar ni esperar al sondeo. Cliente SSE real; solo el EventSource y
 * el HTTP son falsos.
 */
class EventSourceConOyentes {
  static instancias: EventSourceConOyentes[] = []
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  oyentes = new Map<string, ((e: MessageEvent) => void)[]>()
  constructor(public url: string) {
    EventSourceConOyentes.instancias.push(this)
  }
  addEventListener(tipo: string, oyente: (e: MessageEvent) => void) {
    this.oyentes.set(tipo, [...(this.oyentes.get(tipo) ?? []), oyente])
  }
  emitir(tipo: string, datos: unknown) {
    // Como EventSource: un evento con nombre sin oyente se descarta.
    this.oyentes.get(tipo)?.forEach((oyente) => oyente({ data: JSON.stringify(datos) } as MessageEvent))
  }
  close() {}
}

function alerta(id: string, estado: AlertaTermica['estado']): AlertaTermica {
  return {
    id, reading_id: 'l-1', device_id: 'FARM-01', nivel_riesgo: 'excursion_critica', mensaje: 'Fuera de rango.',
    estado, created_at: '2026-11-29T02:57:00Z', temperatura_pico: 9.7,
    revisada: estado !== 'pendiente', revisada_por: null, reconocida_en: null, atendida_en: null,
  }
}

describe('alerta_actualizada por SSE (D6)', () => {
  let filas: AlertaTermica[]
  let adaptador: ReturnType<typeof instalarAdaptadorFalso>

  beforeEach(() => {
    EventSourceConOyentes.instancias = []
    vi.stubGlobal('EventSource', EventSourceConOyentes)
    setAccessToken('token-de-prueba')
    useEstadoVivoStore.getState().reiniciar()
    filas = [alerta('a-1', 'pendiente')]
    adaptador = instalarAdaptadorFalso((req) => {
      if (req.url === '/api/auth/sse-ticket') return { data: { ticket: 't' } }
      if (req.url === '/api/alertas') return { data: filas.filter((a) => a.estado === req.params.estado) }
      return { data: [] }
    })
  })

  afterEach(() => {
    adaptador.restaurar()
    setAccessToken(null)
    vi.unstubAllGlobals()
  })

  async function fuente() {
    await waitFor(() => expect(EventSourceConOyentes.instancias).toHaveLength(1))
    return EventSourceConOyentes.instancias[0]
  }

  it('la atención hecha en otra sesión baja «Alertas pendientes (N)» y el contador en vivo', async () => {
    const vivo = renderHook(() => useFuenteEstadoVivo())
    const bandeja = renderHook(() => useAlertasPendientes())
    await waitFor(() => expect(bandeja.result.current.total).toBe(1))
    await waitFor(() => expect(useEstadoVivoStore.getState().alertas?.total).toBe(1))
    const sse = await fuente()

    // Otra sesión la atendió: el backend ya hizo COMMIT y lo anuncia.
    filas = [alerta('a-1', 'atendida')]
    sse.emitir('alerta_actualizada', {
      id: 'a-1', device_id: 'FARM-01', estado: 'atendida', cambio: 'atencion',
      actor_id: 'u-2', timestamp: '2026-11-29T02:59:00+00:00',
    })

    await waitFor(() => expect(bandeja.result.current.total).toBe(0))
    await waitFor(() => expect(useEstadoVivoStore.getState().alertas?.total).toBe(0))
    bandeja.unmount()
    vivo.unmount()
  })

  it('el reconocimiento la mantiene en la bandeja con su estado nuevo', async () => {
    const bandeja = renderHook(() => useAlertasPendientes())
    await waitFor(() => expect(bandeja.result.current.alertas.map((a) => a.estado)).toEqual(['pendiente']))
    const sse = await fuente()

    filas = [alerta('a-1', 'reconocida')]
    sse.emitir('alerta_actualizada', {
      id: 'a-1', device_id: 'FARM-01', estado: 'reconocida', cambio: 'reconocimiento',
      actor_id: 'u-2', timestamp: '2026-11-29T02:58:00+00:00',
    })

    await waitFor(() => expect(bandeja.result.current.alertas.map((a) => a.estado)).toEqual(['reconocida']))
    expect(bandeja.result.current.total).toBe(1)
    bandeja.unmount()
  })
})

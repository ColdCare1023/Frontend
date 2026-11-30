import { act, renderHook, waitFor } from '@testing-library/react'
import type { AxiosRequestConfig, AxiosResponse } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useAtendidasRecientes } from '@/application/hooks/useAtendidasRecientes'
import { useFuenteEstadoVivo } from '@/application/hooks/useEstadoVivo'
import { useEstadoVivoStore } from '@/application/stores/estadoVivoStore'
import type { AlertaTermica } from '@/domain/entities/AlertaTermica'
import { apiClient } from '@/infrastructure/api/apiClient'
import type { EventoAlerta, OyentesTiempoReal } from '@/infrastructure/sse/sseClient'

const oyentes = vi.hoisted(() => new Set<OyentesTiempoReal>())
vi.mock('@/infrastructure/sse/sseClient', () => ({
  suscribirseTiempoReal: (o: OyentesTiempoReal) => {
    oyentes.add(o)
    return () => oyentes.delete(o)
  },
}))

const evento = (estado: 'reconocida' | 'atendida'): EventoAlerta => ({
  tipo: 'alerta_actualizada', id: 'a-1', device_id: 'FARM-01', estado,
  cambio: estado === 'atendida' ? 'atencion' : 'reconocimiento', actor_id: 'u-2', timestamp: '2026-11-29T03:00:00Z',
})
const emitir = (e: EventoAlerta) => act(() => oyentes.forEach((o) => o.onAlerta?.(e)))

function alerta(id: string, estado: AlertaTermica['estado']): AlertaTermica {
  return {
    id, reading_id: 'l-1', device_id: 'FARM-01', nivel_riesgo: 'excursion_critica', mensaje: 'Fuera de rango.',
    estado, created_at: '2026-11-29T02:57:00Z', temperatura_pico: 9.7,
    revisada: estado !== 'pendiente', revisada_por: null, reconocida_en: null, atendida_en: null,
  }
}

interface Pendiente {
  config: AxiosRequestConfig
  responder: (data: unknown) => void
}

/**
 * Revisión D6: cada reconocer/atender dispara ahora una relectura. Dos eventos
 * seguidos de la misma alerta (reconocimiento y atención, separados más que el
 * agrupado) lanzan dos GET en paralelo; si la primera responde después que la
 * segunda, el contador no debe quedarse con el valor viejo.
 */
describe('relecturas por SSE: una respuesta obsoleta no pisa la más reciente', () => {
  let pendientes: Pendiente[]
  let adaptadorPrevio: typeof apiClient.defaults.adapter

  beforeEach(() => {
    oyentes.clear()
    pendientes = []
    adaptadorPrevio = apiClient.defaults.adapter
    apiClient.defaults.adapter = vi.fn(
      (config: AxiosRequestConfig) =>
        new Promise<AxiosResponse>((resolver) => {
          pendientes.push({
            config,
            responder: (data) => resolver({ data, status: 200, statusText: '', headers: {}, config } as AxiosResponse),
          })
        }),
    )
    useEstadoVivoStore.getState().reiniciar()
  })

  afterEach(() => {
    apiClient.defaults.adapter = adaptadorPrevio
  })

  /** Peticiones de alertas aún sin responder, en orden de envío. */
  const alertasEnVuelo = (estado: string) =>
    pendientes.filter((p) => p.config.url === '/api/alertas' && (p.config.params as Record<string, string>).estado === estado)

  it('«Alertas pendientes (N)» del estado en vivo', async () => {
    const vivo = renderHook(() => useFuenteEstadoVivo())
    await waitFor(() => expect(alertasEnVuelo('pendiente')).toHaveLength(1))
    pendientes.find((p) => p.config.url === '/api/dispositivos/estado-operativo')?.responder([])
    alertasEnVuelo('pendiente')[0].responder([alerta('a-1', 'pendiente')])
    alertasEnVuelo('reconocida')[0].responder([])
    await waitFor(() => expect(useEstadoVivoStore.getState().alertas?.total).toBe(1))

    // Reconocimiento y, más tarde que el agrupado, atención: dos relecturas en vuelo.
    emitir(evento('reconocida'))
    await waitFor(() => expect(alertasEnVuelo('pendiente')).toHaveLength(2))
    emitir(evento('atendida'))
    await waitFor(() => expect(alertasEnVuelo('pendiente')).toHaveLength(3))

    // Responde primero la más reciente (ya atendida) y después la anterior.
    await act(async () => {
      alertasEnVuelo('pendiente')[2].responder([])
      alertasEnVuelo('reconocida')[2].responder([])
    })
    await waitFor(() => expect(useEstadoVivoStore.getState().alertas?.total).toBe(0))
    await act(async () => {
      alertasEnVuelo('pendiente')[1].responder([])
      alertasEnVuelo('reconocida')[1].responder([alerta('a-1', 'reconocida')])
    })

    expect(useEstadoVivoStore.getState().alertas?.total).toBe(0)
    vivo.unmount()
  })

  it('«Atendidas recientemente»', async () => {
    const { result, unmount } = renderHook(() => useAtendidasRecientes())
    await waitFor(() => expect(alertasEnVuelo('atendida')).toHaveLength(1))
    await act(async () => alertasEnVuelo('atendida')[0].responder([]))

    act(() => {
      void result.current.recargar()
      void result.current.recargar()
    })
    await waitFor(() => expect(alertasEnVuelo('atendida')).toHaveLength(3))
    await act(async () => alertasEnVuelo('atendida')[2].responder([alerta('a-1', 'atendida')]))
    await act(async () => alertasEnVuelo('atendida')[1].responder([]))

    expect(result.current.alertas.map((a) => a.id)).toEqual(['a-1'])
    unmount()
  })
})

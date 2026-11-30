/**
 * HU-32 esc. 2: «Dado que la red local de la farmacia o el enlace con el
 * servidor falla, cuando el cliente React detecta la ruptura del flujo
 * continuo, entonces muestra un indicador visual en amarillo de
 * "reconectando..." e intenta restablecer el canal SSE automáticamente
 * mediante un backoff de reintentos».
 *
 * Extremo a extremo en el cliente, con temporizadores falsos: el cliente SSE
 * real (sseClient.ts), el hook real (useMonitoreoTermico) y la celda real
 * (CeldaLectura). Solo se sustituyen EventSource (no existe en jsdom) y la red
 * (adaptador de axios). Se miden los tiempos: el indicador cambia en el mismo
 * instante del corte y los reintentos van a 1 s, 2 s, 4 s…
 *
 * Tono: el indicador usa el token `warning` (ámbar, #b45f06 en claro y
 * #e4a23a en oscuro). Se toma como el «amarillo» del criterio; ver la decisión
 * provisional en el README.
 */
import { act, render, screen } from '@testing-library/react'
import type { AxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useMonitoreoTermico } from '@/application/hooks/useMonitoreoTermico'
import type { LecturaTermica } from '@/domain/entities/LecturaTermica'
import { setAccessToken } from '@/infrastructure/api/apiClient'
import { REINTENTO_BASE_MS } from '@/infrastructure/sse/sseClient'
import { CeldaLectura } from '@/presentation/pages/dashboard/CeldaLectura'
import { instalarAdaptadorFalso } from '../../../ayudas'

class EventSourceFalso {
  static instancias: EventSourceFalso[] = []
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  cerrado = false
  constructor(public url: string) {
    EventSourceFalso.instancias.push(this)
  }
  addEventListener() {}
  close() {
    this.cerrado = true
  }
}

function Arnes() {
  const { ultima, sseConectado, motivoDesconexion, estadoHistorial, reintentar } = useMonitoreoTermico(24, 'FARM-01-CDL')
  return (
    <CeldaLectura
      ultima={ultima}
      estadoHistorial={estadoHistorial}
      reintentar={reintentar}
      deviceId="FARM-01-CDL"
      desactualizado={false}
      sseConectado={sseConectado}
      motivoDesconexion={motivoDesconexion}
      extremos={null}
      ventana="las últimas 24 h"
    />
  )
}

type Red = 'ok' | 'sin_red' | 'backend_caido'

function lecturaReciente(): LecturaTermica {
  return {
    id: 'l-1',
    device_id: 'FARM-01-CDL',
    timestamp: new Date().toISOString(),
    temperatura_interna: 4.6,
    temperatura_ambiental: 21,
    humedad_ambiental: 55,
    apertura_refrigerador: false,
    estado_conectividad: 'online',
    nivel_riesgo: 'normal',
    riesgo_efectivo: 'normal',
    excursion_confirmada: false,
    estado_inferencia: 'completada',
  } as LecturaTermica
}

describe('HU-32 esc. 2: indicador «Reconectando…» al perder la red o el backend, y vuelta a «En vivo»', () => {
  let red: Red = 'ok'
  let adaptador: ReturnType<typeof instalarAdaptadorFalso>

  beforeEach(() => {
    vi.useFakeTimers()
    EventSourceFalso.instancias = []
    vi.stubGlobal('EventSource', EventSourceFalso)
    setAccessToken('token-de-prueba')
    red = 'ok'
    adaptador = instalarAdaptadorFalso((config: AxiosRequestConfig) => {
      if (red === 'sin_red') throw new Error('Network Error')
      if (config.url === '/api/auth/sse-ticket') return red === 'backend_caido' ? { status: 503, data: {} } : { data: { ticket: 't' } }
      // Historial: una lectura reciente, para que la celda muestre su pie de estado.
      if (config.url === '/api/lecturas') return { data: [lecturaReciente()] }
      return { data: [] }
    })
  })

  afterEach(() => {
    adaptador.restaurar()
    setAccessToken(null)
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  const tickets = () => adaptador.peticiones.filter((p) => p.url === '/api/auth/sse-ticket').length
  const avanzar = (ms: number) => act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
  const indicador = () => screen.queryByText('Reconectando al flujo de lecturas…')

  async function conectar() {
    const vista = render(<Arnes />)
    await avanzar(0)
    expect(EventSourceFalso.instancias).toHaveLength(1)
    act(() => EventSourceFalso.instancias[0].onopen?.())
    expect(screen.getByText('En vivo')).toBeInTheDocument()
    expect(indicador()).not.toBeInTheDocument()
    return vista
  }

  it('sin red: el corte se ve al instante en ámbar y se reintenta a 1 s, 2 s y 4 s hasta volver a «En vivo»', async () => {
    const vista = await conectar()

    // t = 0: se cae la red; el navegador dispara `error` en el EventSource.
    red = 'sin_red'
    act(() => EventSourceFalso.instancias[0].onerror?.())
    const aviso = indicador()
    expect(aviso).toBeInTheDocument()
    expect(aviso).toHaveClass('text-warning-700')
    expect(aviso?.previousElementSibling).toHaveClass('bg-warning-600')
    expect(screen.queryByText('En vivo')).not.toBeInTheDocument()
    expect(EventSourceFalso.instancias[0].cerrado).toBe(true)
    expect(tickets()).toBe(1)

    // Backoff: primer reintento a 1 s (falla), el segundo 2 s después (falla).
    await avanzar(REINTENTO_BASE_MS - 1)
    expect(tickets()).toBe(1)
    await avanzar(1)
    expect(tickets()).toBe(2)
    expect(indicador()).toBeInTheDocument()
    await avanzar(2 * REINTENTO_BASE_MS - 1)
    expect(tickets()).toBe(2)
    await avanzar(1)
    expect(tickets()).toBe(3)
    expect(indicador()).toBeInTheDocument()

    // Vuelve la red: el tercer reintento, 4 s después, abre el canal otra vez.
    red = 'ok'
    await avanzar(4 * REINTENTO_BASE_MS - 1)
    expect(tickets()).toBe(3)
    await avanzar(1)
    expect(tickets()).toBe(4)
    expect(EventSourceFalso.instancias).toHaveLength(2)
    expect(indicador()).toBeInTheDocument()
    act(() => EventSourceFalso.instancias[1].onopen?.())
    // 7 s después del corte (1 + 2 + 4), el indicador vuelve a normal.
    expect(indicador()).not.toBeInTheDocument()
    expect(screen.getByText('En vivo')).toBeInTheDocument()

    vista.unmount()
  })

  it('backend caído (503 al pedir ticket): mismo indicador y vuelve a «En vivo» cuando el servidor responde', async () => {
    const vista = await conectar()

    red = 'backend_caido'
    act(() => EventSourceFalso.instancias[0].onerror?.())
    expect(indicador()).toBeInTheDocument()

    await avanzar(REINTENTO_BASE_MS)
    expect(tickets()).toBe(2)
    expect(indicador()).toBeInTheDocument()

    red = 'ok'
    await avanzar(2 * REINTENTO_BASE_MS)
    expect(tickets()).toBe(3)
    act(() => EventSourceFalso.instancias.at(-1)!.onopen?.())
    expect(indicador()).not.toBeInTheDocument()
    expect(screen.getByText('En vivo')).toBeInTheDocument()

    // Tras reabrir, el backoff vuelve a 1 s para el siguiente corte.
    act(() => EventSourceFalso.instancias.at(-1)!.onerror?.())
    expect(indicador()).toBeInTheDocument()
    await avanzar(REINTENTO_BASE_MS)
    expect(tickets()).toBe(4)

    vista.unmount()
  })
})

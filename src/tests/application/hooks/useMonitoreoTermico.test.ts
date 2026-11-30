import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { LecturaTermica } from '@/domain/entities/LecturaTermica'

const suscribirseLecturas = vi.hoisted(() => vi.fn())
vi.mock('@/infrastructure/sse/sseClient', () => ({ suscribirseLecturas }))

import { MARGEN_RECUPERACION_MS, MAX_LECTURAS_EN_MEMORIA, totalDeCabecera, useMonitoreoTermico } from '@/application/hooks/useMonitoreoTermico'
import { instalarAdaptadorFalso } from '@/tests/ayudas'

/**
 * Comportamiento del monitoreo en vivo con lecturas llegando de forma
 * sostenida (RF-11).
 *
 * Un refrigerador emite del orden de 2.880 lecturas al día. El dashboard es
 * una pantalla que se deja abierta durante la jornada, así que lo que importa
 * no es cómo se comporta con una lectura, sino qué pasa tras varios miles.
 */

function lectura(indice: number, over: Partial<LecturaTermica> = {}): LecturaTermica {
  return {
    id: `l-${indice}`,
    device_id: 'FARM-01-CDL',
    timestamp: new Date(Date.now() + indice * 1000).toISOString(),
    temperatura_ambiental: 21,
    humedad_ambiental: 60,
    temperatura_interna: 5,
    apertura_refrigerador: false,
    duracion_apertura_segundos: 0,
    estado_conectividad: 'online',
    nivel_riesgo: 'normal',
    excursion_confirmada: false,
    riesgo_efectivo: 'normal',
    confianza_ia: 0.98,
    modelo_version: '1.0.0',
    origen_clasificacion: 'random_forest',
    estado_inferencia: 'completada',
    motivo_no_inferencia: null,
    ...over,
  }
}

describe('useMonitoreoTermico con flujo SSE sostenido', () => {
  let adaptador: ReturnType<typeof instalarAdaptadorFalso>
  let emitir: (lectura: LecturaTermica) => void
  let cambiarEstado: (conectado: boolean, motivo?: 'demasiados_flujos') => void
  let cerrar: ReturnType<typeof vi.fn>

  beforeEach(() => {
    adaptador = instalarAdaptadorFalso(() => ({ data: [] }))
    cerrar = vi.fn()
    suscribirseLecturas.mockReset()
    suscribirseLecturas.mockImplementation((onLectura, onEstado) => {
      emitir = onLectura
      cambiarEstado = onEstado
      return cerrar
    })
  })

  afterEach(() => adaptador.restaurar())

  it('acota la serie en memoria por muchas lecturas que lleguen', async () => {
    const { result } = renderHook(() => useMonitoreoTermico())
    const total = MAX_LECTURAS_EN_MEMORIA + 50

    await act(async () => {
      for (let i = 0; i < total; i++) emitir(lectura(i))
    })

    // Sin tope, un rango ampliado a semanas acumularía sin fin: la gráfica se
    // vuelve ilegible y cada repintado recorre el array entero.
    expect(result.current.serie.length).toBeLessThanOrEqual(MAX_LECTURAS_EN_MEMORIA)
  })

  it('conserva las lecturas más recientes, no las primeras', async () => {
    const { result } = renderHook(() => useMonitoreoTermico())
    await act(async () => {
      await new Promise((resolver) => setTimeout(resolver, 0))
    })

    const total = MAX_LECTURAS_EN_MEMORIA + 50
    await act(async () => {
      for (let i = 0; i < total; i++) emitir(lectura(i))
    })

    // El descarte debe caer por el extremo antiguo: lo que interesa del
    // monitoreo en vivo es el ahora.
    expect(result.current.ultima?.id).toBe(`l-${total - 1}`)
    expect(result.current.serie[0].id).toBe(`l-${total - MAX_LECTURAS_EN_MEMORIA}`)
  })

  it('no descarta una lectura en vivo que se adelante al historial', async () => {
    // La suscripción SSE y el GET del historial arrancan en el mismo efecto.
    // Si la lectura en vivo gana la carrera, el historial no puede borrarla:
    // podría ser precisamente la excursión que motivó abrir el dashboard.
    adaptador.restaurar()
    adaptador = instalarAdaptadorFalso(() => ({ data: [lectura(1), lectura(0)] }))

    const { result } = renderHook(() => useMonitoreoTermico())
    await act(async () => {
      emitir(lectura(99, { nivel_riesgo: 'excursion_critica' }))
    })
    await act(async () => {
      await new Promise((resolver) => setTimeout(resolver, 0))
    })

    const ids = result.current.serie.map((l) => l.id)
    expect(ids).toContain('l-99')
    // Y el historial queda antes que la lectura en vivo, en orden cronológico.
    expect(ids).toEqual(['l-0', 'l-1', 'l-99'])
  })

  it('no duplica una lectura que llegue por SSE y también en el historial', async () => {
    adaptador.restaurar()
    adaptador = instalarAdaptadorFalso(() => ({ data: [lectura(5)] }))

    const { result } = renderHook(() => useMonitoreoTermico())
    await act(async () => emitir(lectura(5)))
    await act(async () => {
      await new Promise((resolver) => setTimeout(resolver, 0))
    })

    expect(result.current.serie.filter((l) => l.id === 'l-5')).toHaveLength(1)
  })

  it('no duplica una lectura reenviada por SSE tras reconexión', async () => {
    const { result } = renderHook(() => useMonitoreoTermico())
    await act(async () => {
      emitir(lectura(5))
      cambiarEstado(false)
      cambiarEstado(true)
      emitir(lectura(5))
      emitir(lectura(6))
    })

    expect(result.current.serie.map((l) => l.id)).toEqual(['l-5', 'l-6'])
  })

  it('distingue historial vacío de fallo de carga sin descartar SSE', async () => {
    adaptador.restaurar()
    adaptador = instalarAdaptadorFalso(() => ({ status: 500 }))

    const { result } = renderHook(() => useMonitoreoTermico())
    expect(result.current.estadoHistorial).toBe('cargando')
    await act(async () => {
      await new Promise((resolver) => setTimeout(resolver, 0))
    })
    expect(result.current.estadoHistorial).toBe('error')
    await act(async () => emitir(lectura(7)))
    expect(result.current.ultima?.id).toBe('l-7')
    expect(result.current.estadoHistorial).toBe('error')
  })

  it('marca historial vacío como carga completa', async () => {
    const { result } = renderHook(() => useMonitoreoTermico())
    await act(async () => {
      await new Promise((resolver) => setTimeout(resolver, 0))
    })
    expect(result.current.estadoHistorial).toBe('completo')
    expect(result.current.serie).toEqual([])
  })

  it('conserva gráfica y lectura actual mientras cambia la ventana temporal', async () => {
    const muestra = lectura(28, { timestamp: new Date().toISOString() })
    const { result, rerender } = renderHook(
      ({ horas }: { horas: number }) => useMonitoreoTermico(horas),
      { initialProps: { horas: 24 } },
    )
    await act(async () => {
      await new Promise((resolver) => setTimeout(resolver, 0))
      emitir(muestra)
    })

    rerender({ horas: 1 })
    expect(result.current.estadoHistorial).toBe('cargando')
    expect(result.current.ultima).toEqual(muestra)
    expect(result.current.serie).toEqual([muestra])

    await act(async () => {
      await new Promise((resolver) => setTimeout(resolver, 0))
    })
    expect(result.current.ultima).toEqual(muestra)
    expect(result.current.serie).toEqual([muestra])
  })

  it('mantiene la serie en orden cronológico ascendente para la gráfica', async () => {
    const { result } = renderHook(() => useMonitoreoTermico())

    await act(async () => {
      for (let i = 0; i < 10; i++) emitir(lectura(i))
    })

    const instantes = result.current.serie.map((l) => new Date(l.timestamp).getTime())
    expect([...instantes].sort((a, b) => a - b)).toEqual(instantes)
  })

  it('expone la última excursión aunque llegue entre lecturas normales', async () => {
    const { result } = renderHook(() => useMonitoreoTermico())
    await act(async () => {
      await new Promise((resolver) => setTimeout(resolver, 0))
    })

    await act(async () => {
      emitir(lectura(1))
      emitir(lectura(2, { nivel_riesgo: 'excursion_critica', temperatura_interna: 11.4 }))
    })

    expect(result.current.ultima?.nivel_riesgo).toBe('excursion_critica')
    expect(result.current.ultima?.temperatura_interna).toBe(11.4)
  })

  it('refleja la caída y la recuperación del stream', async () => {
    const { result } = renderHook(() => useMonitoreoTermico())

    await act(async () => cambiarEstado(true))
    expect(result.current.sseConectado).toBe(true)

    await act(async () => cambiarEstado(false))
    expect(result.current.sseConectado).toBe(false)
  })

  it('HU-32 esc. 3: expone el motivo «demasiados_flujos» y lo limpia al reconectar', async () => {
    const { result } = renderHook(() => useMonitoreoTermico())

    await act(async () => cambiarEstado(false, 'demasiados_flujos'))
    expect(result.current.sseConectado).toBe(false)
    expect(result.current.motivoDesconexion).toBe('demasiados_flujos')

    await act(async () => cambiarEstado(true))
    expect(result.current.motivoDesconexion).toBeNull()

    await act(async () => cambiarEstado(false))
    expect(result.current.motivoDesconexion).toBeNull()
  })

  it('cierra la suscripción al desmontar, sin dejar el stream abierto', async () => {
    const { unmount } = renderHook(() => useMonitoreoTermico())

    unmount()

    expect(cerrar).toHaveBeenCalledTimes(1)
  })

  it('se suscribe una sola vez, no en cada repintado', async () => {
    const { rerender } = renderHook(() => useMonitoreoTermico())

    rerender()
    rerender()

    // Una suscripción por repintado abriría un EventSource nuevo por cada
    // lectura recibida: el efecto de bola de nieve clásico del SSE.
    expect(suscribirseLecturas).toHaveBeenCalledTimes(1)
  })
})


describe('useMonitoreoTermico por dispositivo (HU-31/HU-33)', () => {
  let adaptador: ReturnType<typeof instalarAdaptadorFalso>
  let emitir: (lectura: LecturaTermica) => void

  beforeEach(() => {
    adaptador = instalarAdaptadorFalso(() => ({ data: [] }))
    suscribirseLecturas.mockReset()
    suscribirseLecturas.mockImplementation((onLectura) => {
      emitir = onLectura
      return vi.fn()
    })
  })

  afterEach(() => adaptador.restaurar())

  it('pide el historial solo del equipo seleccionado', async () => {
    renderHook(() => useMonitoreoTermico(24, 'ESP32_FARMACIA_01'))
    await act(async () => {})

    const historial = adaptador.peticiones.find((p) => p.url === '/api/lecturas')
    expect(historial?.params.device_id).toBe('ESP32_FARMACIA_01')
  })

  it('ignora en vivo las lecturas de otros equipos', async () => {
    const { result } = renderHook(() => useMonitoreoTermico(24, 'ESP32_FARMACIA_01'))

    await act(async () => {
      emitir(lectura(1, { id: 'otro', device_id: 'ESP32_FARMACIA_02', temperatura_interna: 30 }))
      emitir(lectura(2, { id: 'propio', device_id: 'ESP32_FARMACIA_01', temperatura_interna: 5 }))
    })

    expect(result.current.serie.map((l) => l.id)).toEqual(['propio'])
    expect(result.current.ultima?.device_id).toBe('ESP32_FARMACIA_01')
  })

  it('al cambiar de equipo descarta la serie del anterior', async () => {
    const { result, rerender } = renderHook(({ id }) => useMonitoreoTermico(24, id), {
      initialProps: { id: 'ESP32_FARMACIA_01' },
    })
    await act(async () => emitir(lectura(1, { device_id: 'ESP32_FARMACIA_01' })))
    expect(result.current.serie).toHaveLength(1)

    rerender({ id: 'ESP32_FARMACIA_02' })
    await act(async () => {})

    expect(result.current.serie).toHaveLength(0)
    expect(result.current.ultima).toBeNull()
  })
})

describe('useMonitoreoTermico: cobertura del historial (HU-31, X-Total-Count)', () => {
  let adaptador: ReturnType<typeof instalarAdaptadorFalso>

  beforeEach(() => {
    suscribirseLecturas.mockReset()
    suscribirseLecturas.mockImplementation(() => vi.fn())
  })

  afterEach(() => adaptador.restaurar())

  it('expone cuántas lecturas llegaron frente al total de la ventana', async () => {
    adaptador = instalarAdaptadorFalso(() => ({ data: [lectura(1), lectura(0)], headers: { 'x-total-count': '8640' } }))
    const { result } = renderHook(() => useMonitoreoTermico(24, 'FARM-01-CDL'))
    await act(async () => {})

    expect(result.current.cobertura).toEqual({ recibidas: 2, total: 8640 })
  })

  it('sin la cabecera (backend anterior) el total es desconocido, no cero', async () => {
    adaptador = instalarAdaptadorFalso(() => ({ data: [lectura(0)] }))
    const { result } = renderHook(() => useMonitoreoTermico(24, 'FARM-01-CDL'))
    await act(async () => {})

    expect(result.current.cobertura).toEqual({ recibidas: 1, total: null })
  })
})

describe('totalDeCabecera', () => {
  it('lee la cabecera de AxiosHeaders o de un objeto plano, y descarta valores inválidos', () => {
    expect(totalDeCabecera({ 'x-total-count': '42' })).toBe(42)
    expect(totalDeCabecera({ get: (n: string) => (n === 'x-total-count' ? '7' : null) })).toBe(7)
    expect(totalDeCabecera({ 'x-total-count': 'abc' })).toBeNull()
    expect(totalDeCabecera({ 'x-total-count': '-1' })).toBeNull()
    expect(totalDeCabecera({})).toBeNull()
    expect(totalDeCabecera(undefined)).toBeNull()
  })
})

describe('useMonitoreoTermico: al reintentar o ampliar la ventana', () => {
  let adaptador: ReturnType<typeof instalarAdaptadorFalso>

  beforeEach(() => {
    suscribirseLecturas.mockReset()
    suscribirseLecturas.mockImplementation(() => vi.fn())
  })

  afterEach(() => adaptador.restaurar())

  it('una lectura nueva del historial queda al final, no antes de lo ya mostrado', async () => {
    let datos = [lectura(2), lectura(1)]
    adaptador = instalarAdaptadorFalso(() => ({ data: datos }))
    const { result } = renderHook(() => useMonitoreoTermico(24, 'FARM-01-CDL'))
    await act(async () => {})
    expect(result.current.serie.map((l) => l.id)).toEqual(['l-1', 'l-2'])

    // Reintento: el backend devuelve además una lectura más nueva y otra más antigua.
    datos = [lectura(3), lectura(2), lectura(1), lectura(0)]
    await act(async () => result.current.reintentar())
    expect(result.current.serie.map((l) => l.id)).toEqual(['l-0', 'l-1', 'l-2', 'l-3'])
    expect(result.current.ultima?.id).toBe('l-3')
  })

  it('HU-07: si el servidor reancló una lectura sin hora, su versión reemplaza a la recibida antes', async () => {
    const sinHora = lectura(5, { sin_hora: true, time_quality: 'unsynced', origen_hora: 'recepcion' })
    let datos = [sinHora]
    adaptador = instalarAdaptadorFalso(() => ({ data: datos }))
    const { result } = renderHook(() => useMonitoreoTermico(24, 'FARM-01-CDL'))
    await act(async () => {})
    expect(result.current.ultima?.sin_hora).toBe(true)

    const reanclada = { ...sinHora, sin_hora: false, origen_hora: 'reconstruida' as const, timestamp_estimado: sinHora.timestamp }
    datos = [reanclada]
    await act(async () => result.current.reintentar())
    expect(result.current.serie).toHaveLength(1)
    expect(result.current.serie[0].sin_hora).toBe(false)
    expect(result.current.ultima?.origen_hora).toBe('reconstruida')
  })
})

/**
 * HU-32 esc. 3: el backend cierra el flujo de un suscriptor lento (cola llena)
 * y la red puede cortarse. El SSE no reenvía lo emitido durante el corte, así
 * que al reconectar el hook vuelve a pedir el tramo perdido desde la última
 * lectura vista, sin duplicar puntos.
 */
describe('useMonitoreoTermico: recupera el tramo perdido al reconectar (HU-32 esc. 3)', () => {
  let adaptador: ReturnType<typeof instalarAdaptadorFalso>
  let emitir: (lectura: LecturaTermica) => void
  let cambiarEstado: (conectado: boolean) => void
  let respuestas: LecturaTermica[][]

  beforeEach(() => {
    respuestas = []
    adaptador = instalarAdaptadorFalso(() => ({ data: respuestas.shift() ?? [] }))
    suscribirseLecturas.mockReset()
    suscribirseLecturas.mockImplementation((onLectura, onEstado) => {
      emitir = onLectura
      cambiarEstado = onEstado
      return vi.fn()
    })
  })

  afterEach(() => adaptador.restaurar())

  const pedidasDeLecturas = () => adaptador.peticiones.filter((p) => p.url === '/api/lecturas')

  it('tras un corte pide las lecturas desde la última vista y las añade sin duplicar', async () => {
    // Instantes fijos: `lectura(i)` toma Date.now() al construirse.
    const l = [0, 1, 2, 3, 4, 5].map((i) => lectura(i))
    respuestas.push([l[1], l[0]])
    const { result } = renderHook(() => useMonitoreoTermico(24, 'FARM-01-CDL'))
    await act(async () => {})
    await act(async () => {
      cambiarEstado(true)
      emitir(l[2])
    })
    // Historial y el tramo de la primera conexión (HU-32: ver más abajo).
    expect(pedidasDeLecturas()).toHaveLength(2)

    // Corte (cola llena o red): l-3 y l-4 se emiten sin que este cliente las reciba.
    await act(async () => cambiarEstado(false))
    // El backend devuelve también l-2 (lo cubre el margen): no debe repetirse.
    respuestas.push([l[4], l[3], l[2]])
    await act(async () => {
      cambiarEstado(true)
      // Una lectura en vivo que llega mientras la petición del tramo está en vuelo.
      emitir(l[5])
    })
    await act(async () => {})

    const recuperacion = pedidasDeLecturas()[2]
    expect(recuperacion).toBeDefined()
    expect(recuperacion.params.device_id).toBe('FARM-01-CDL')
    expect(recuperacion.params.desde).toBe(new Date(Date.parse(l[2].timestamp) - MARGEN_RECUPERACION_MS).toISOString())
    expect(result.current.serie.map((x) => x.id)).toEqual(['l-0', 'l-1', 'l-2', 'l-3', 'l-4', 'l-5'])
    expect(result.current.ultima?.id).toBe('l-5')
  })

  it('recupera la última lectura perdida aunque no llegue nada más en vivo', async () => {
    respuestas.push([lectura(0)])
    const { result } = renderHook(() => useMonitoreoTermico(24, 'FARM-01-CDL'))
    await act(async () => {})
    await act(async () => cambiarEstado(true))
    await act(async () => cambiarEstado(false))
    respuestas.push([lectura(0), lectura(1, { temperatura_interna: 9.2, nivel_riesgo: 'excursion_critica' })])
    await act(async () => cambiarEstado(true))
    await act(async () => {})

    expect(result.current.ultima?.id).toBe('l-1')
    expect(result.current.ultima?.temperatura_interna).toBe(9.2)
    expect(result.current.serie.map((l) => l.id)).toEqual(['l-0', 'l-1'])
  })

  it('recupera una lectura perdida con instante anterior a la última vista (llegó fuera de orden)', async () => {
    // El SSE entrega en orden de ingesta, no de captura: sin filtro de equipo
    // (Dashboard), con relojes de nodos desfasados o una lectura reanclada,
    // lo perdido en el corte puede ser más antiguo que lo último visto.
    const servidor: LecturaTermica[] = []
    adaptador.restaurar()
    adaptador = instalarAdaptadorFalso((config) => {
      const desdeMs = Date.parse(String(config.params?.desde))
      return { data: servidor.filter((l) => Date.parse(l.timestamp) >= desdeMs).reverse() }
    })
    const a0 = lectura(0)
    const bVista = lectura(60, { id: 'b-60', device_id: 'FARM-02-CDL' })
    const aPerdida = lectura(30, { id: 'a-30' })
    servidor.push(a0)
    const { result } = renderHook(() => useMonitoreoTermico(24, null))
    await act(async () => {})
    await act(async () => cambiarEstado(true))
    servidor.push(bVista)
    await act(async () => emitir(bVista))

    await act(async () => cambiarEstado(false))
    servidor.push(aPerdida)
    await act(async () => cambiarEstado(true))
    await act(async () => {})

    const recuperacion = pedidasDeLecturas().at(-1)
    expect(recuperacion?.params.desde).toBe(new Date(Date.parse(bVista.timestamp) - MARGEN_RECUPERACION_MS).toISOString())
    expect(result.current.serie.map((l) => l.id)).toEqual(['l-0', 'a-30', 'b-60'])
  })

  it('si el historial falló y la recuperación trae toda la ventana, el historial deja de figurar en error', async () => {
    let llamadas = 0
    const lecturas = [lectura(1), lectura(0)]
    adaptador.restaurar()
    adaptador = instalarAdaptadorFalso(() =>
      ++llamadas === 1 ? { status: 503 } : { data: lecturas, headers: { 'x-total-count': '2' } },
    )
    const { result } = renderHook(() => useMonitoreoTermico(24, 'FARM-01-CDL'))
    await act(async () => {})
    expect(result.current.estadoHistorial).toBe('error')

    await act(async () => cambiarEstado(true))
    await act(async () => {})

    // Sin lectura vista, el tramo es la ventana entera: equivale al historial.
    expect(pedidasDeLecturas()).toHaveLength(2)
    expect(pedidasDeLecturas()[1].params.desde).toBe(pedidasDeLecturas()[0].params.desde)
    expect(result.current.serie.map((l) => l.id)).toEqual(['l-0', 'l-1'])
    expect(result.current.estadoHistorial).toBe('completo')
    expect(result.current.cobertura).toEqual({ recibidas: 2, total: 2 })
  })

  // Historial y flujo arrancan en paralelo: lo ingerido entre la consulta del
  // historial y la apertura del SSE no llega por ninguno de los dos.
  it('la primera conexión pide solo el tramo desde el historial, no repite la ventana', async () => {
    const l0 = lectura(0)
    const l1 = lectura(1)
    respuestas.push([l0])
    const { result } = renderHook(() => useMonitoreoTermico(24, 'FARM-01-CDL'))
    await act(async () => {})
    // l-1 se ingiere tras la consulta del historial y antes de abrir el flujo.
    respuestas.push([l1, l0])
    await act(async () => cambiarEstado(true))
    await act(async () => {})

    const pedidas = pedidasDeLecturas()
    expect(pedidas).toHaveLength(2)
    expect(pedidas[1].params.desde).toBe(new Date(Date.parse(l0.timestamp) - MARGEN_RECUPERACION_MS).toISOString())
    expect(pedidas[1].params.desde).not.toBe(pedidas[0].params.desde)
    expect(result.current.serie.map((l) => l.id)).toEqual(['l-0', 'l-1'])
    expect(result.current.ultima?.id).toBe('l-1')
  })

  it('si el flujo abre antes de que llegue el historial, pide el tramo al llegar este (una sola vez)', async () => {
    const l0 = lectura(0)
    respuestas.push([l0])
    respuestas.push([lectura(1), l0])
    const { result } = renderHook(() => useMonitoreoTermico(24, 'FARM-01-CDL'))
    // Sin esperar la respuesta del historial.
    act(() => cambiarEstado(true))
    await act(async () => {})
    await act(async () => {})

    const pedidas = pedidasDeLecturas()
    expect(pedidas).toHaveLength(2)
    expect(pedidas[1].params.desde).toBe(new Date(Date.parse(l0.timestamp) - MARGEN_RECUPERACION_MS).toISOString())
    expect(result.current.serie.map((l) => l.id)).toEqual(['l-0', 'l-1'])
  })
})

/** HU-35 esc. 1: el evento SSE `puerta` llega al dashboard sin esperar la próxima lectura. */
describe('useMonitoreoTermico: cambio de puerta en vivo (HU-35)', () => {
  let adaptador: ReturnType<typeof instalarAdaptadorFalso>
  let avisar: (aviso: { tipo: string; device_id: string; timestamp: string; detalle: Record<string, unknown> | null }) => void

  beforeEach(() => {
    adaptador = instalarAdaptadorFalso(() => ({ data: [] }))
    suscribirseLecturas.mockReset()
    suscribirseLecturas.mockImplementation((_onLectura, _onEstado, onAviso) => {
      avisar = onAviso
      return vi.fn()
    })
  })

  afterEach(() => adaptador.restaurar())

  it('guarda el último cambio de puerta del equipo e ignora uno más antiguo o de otro equipo', async () => {
    const { result } = renderHook(() => useMonitoreoTermico(24, 'FARM-01-CDL'))
    await act(async () => {})
    expect(result.current.puertaEnVivo).toBeNull()

    await act(async () => avisar({ tipo: 'puerta', device_id: 'FARM-01-CDL', timestamp: '2026-11-14T12:00:10Z', detalle: { door_open: true } }))
    expect(result.current.puertaEnVivo).toEqual({ device_id: 'FARM-01-CDL', abierta: true, desde: '2026-11-14T12:00:10Z' })

    // Repetido tras una reconexión (más antiguo): no pisa el cambio más nuevo.
    await act(async () => avisar({ tipo: 'puerta', device_id: 'FARM-01-CDL', timestamp: '2026-11-14T11:59:00Z', detalle: { door_open: false } }))
    // De otro equipo o sin `door_open`: no aplica.
    await act(async () => avisar({ tipo: 'puerta', device_id: 'FARM-02', timestamp: '2026-11-14T12:01:00Z', detalle: { door_open: false } }))
    await act(async () => avisar({ tipo: 'puerta', device_id: 'FARM-01-CDL', timestamp: '2026-11-14T12:02:00Z', detalle: null }))
    await act(async () => avisar({ tipo: 'buffer_80', device_id: 'FARM-01-CDL', timestamp: '2026-11-14T12:03:00Z', detalle: { door_open: false } }))
    expect(result.current.puertaEnVivo?.abierta).toBe(true)

    await act(async () => avisar({ tipo: 'puerta', device_id: 'FARM-01-CDL', timestamp: '2026-11-14T12:04:00Z', detalle: { door_open: false } }))
    expect(result.current.puertaEnVivo).toEqual({ device_id: 'FARM-01-CDL', abierta: false, desde: '2026-11-14T12:04:00Z' })
  })
})

/**
 * HU-31 esc. 4: con un periodo elegido en el panel de filtros (HU-36), la
 * curva del monitoreo muestra ese periodo. La lectura en vivo sigue
 * actualizando «la última», pero no entra en una curva que terminó antes.
 */
describe('useMonitoreoTermico: periodo del panel de filtros (HU-31 esc. 4)', () => {
  let adaptador: ReturnType<typeof instalarAdaptadorFalso>
  let emitir: (lectura: LecturaTermica) => void
  const periodo = { desde: '2026-11-10T08:00:00.000Z', hasta: '2026-11-10T20:00:00.000Z' }
  const enPeriodo = lectura(0, { id: 'p-1', timestamp: '2026-11-10T12:00:00.000Z' })

  beforeEach(() => {
    adaptador = instalarAdaptadorFalso((config) => (config.url === '/api/lecturas' ? { data: [enPeriodo], headers: { 'x-total-count': '1' } } : { data: [] }))
    suscribirseLecturas.mockReset()
    suscribirseLecturas.mockImplementation((onLectura) => {
      emitir = onLectura
      return vi.fn()
    })
  })
  afterEach(() => adaptador.restaurar())

  it('pide el historial con «desde» y «hasta» del periodo', async () => {
    const { result } = renderHook(() => useMonitoreoTermico(24, 'FARM-01-CDL', periodo))
    await act(async () => {})
    const historial = adaptador.peticiones.find((p) => p.url === '/api/lecturas')
    expect(historial?.params).toMatchObject({ device_id: 'FARM-01-CDL', ...periodo })
    expect(result.current.serie.map((l) => l.id)).toEqual(['p-1'])
  })

  it('una lectura en vivo posterior al periodo actualiza la última, pero no entra en la curva', async () => {
    const { result } = renderHook(() => useMonitoreoTermico(24, 'FARM-01-CDL', periodo))
    await act(async () => {})
    const viva = lectura(1, { id: 'viva', timestamp: new Date().toISOString() })
    await act(async () => emitir(viva))
    expect(result.current.ultima?.id).toBe('viva')
    expect(result.current.serie.map((l) => l.id)).toEqual(['p-1'])
  })

  /**
   * Revisión adversarial: con solo «Desde» el periodo queda abierto. La curva
   * no puede congelarse en el instante de aplicar el filtro: la lectura en
   * vivo posterior entra en ella y el historial se pide sin «hasta».
   */
  it('con un periodo abierto (solo «Desde») la lectura en vivo sigue entrando en la curva', async () => {
    const abierto = { desde: '2026-11-10T08:00:00.000Z', hasta: null }
    const { result } = renderHook(() => useMonitoreoTermico(24, 'FARM-01-CDL', abierto))
    await act(async () => {})
    const historial = adaptador.peticiones.find((p) => p.url === '/api/lecturas')
    expect(historial?.params).toMatchObject({ device_id: 'FARM-01-CDL', desde: abierto.desde })
    expect(historial?.params.hasta).toBeUndefined()
    const viva = lectura(1, { id: 'viva', timestamp: new Date().toISOString() })
    await act(async () => emitir(viva))
    expect(result.current.serie.map((l) => l.id)).toEqual(['p-1', 'viva'])
  })

  it('sin periodo sigue pidiendo las últimas N horas, sin «hasta»', async () => {
    renderHook(() => useMonitoreoTermico(24, 'FARM-01-CDL', null))
    await act(async () => {})
    const historial = adaptador.peticiones.find((p) => p.url === '/api/lecturas')
    expect(historial?.params.hasta).toBeUndefined()
    expect(Date.now() - Date.parse(String(historial?.params.desde))).toBeGreaterThanOrEqual(24 * 3_600_000 - 5_000)
  })
})


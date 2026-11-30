/**
 * HU-36 esc. 1: con un rango personalizado, la tabla (GET /api/lecturas,
 * paginada) y la curva (GET /api/lecturas/serie, agregada) describen el MISMO
 * periodo. Se comprueba cómo cuadra el total sin paginar de la tabla
 * (`X-Total-Count`) con los contadores de la serie.
 *
 * El backend se simula con su contrato REAL (Backend@65babed,
 * src/infrastructure/database/repositories/lectura_repository.py):
 *
 * - `listar`/`contar` (tabla y `X-Total-Count`): `timestamp` (hora de
 *   LLEGADA) entre `desde` y `hasta`, todos los orígenes.
 * - `resumir_periodo` (serie): hora de CAPTURA
 *   `coalesce(timestamp_estimado, timestamp)` entre `desde` y `hasta`, con
 *   `timestamp >= desde` y `timestamp <= hasta + 168 h`. `total_lecturas`
 *   cuenta solo origen «dispositivo» con hora; las «sin hora» y las manuales
 *   van aparte (`lecturas_sin_hora`, `lecturas_manuales`).
 *
 * Por eso la igualdad `X-Total-Count == total_lecturas` solo vale con
 * lecturas del nodo sincronizadas. En general, sin lecturas reancladas que
 * crucen un extremo, `X-Total-Count = total_lecturas + lecturas_sin_hora +
 * lecturas_manuales`, y el Historial explica la diferencia («N sin hora», «N
 * manuales»). Con una lectura `unsynced` reanclada cuya llegada cae fuera del
 * periodo y su captura dentro, la tabla (por llegada) y la curva (por
 * captura) no coinciden: brecha conocida del backend, pendiente de decidir.
 */
import { act, renderHook, waitFor } from '@testing-library/react'
import type { AxiosRequestConfig } from 'axios'
import { afterEach, describe, expect, it } from 'vitest'

import { useHistorial } from '@/application/hooks/useHistorial'
import { lecturasNoDibujadas } from '@/lib/resumenSerie'
import type { LecturaTermica } from '@/domain/entities/LecturaTermica'
import type { SerieTermica } from '@/domain/entities/SerieTermica'
import { instalarAdaptadorFalso } from '../../ayudas'
import { errores, existeRuta } from '../../contrato/validarOpenApi'

const INICIO = Date.parse('2026-07-20T00:00:00Z')
const PASO_MS = 10_000

function lecturasDe(device_id: string, cantidad: number, desfaseMs = 0): LecturaTermica[] {
  return Array.from({ length: cantidad }, (_, i) => ({
    id: `${device_id}-${i}`,
    device_id,
    timestamp: new Date(INICIO + desfaseMs + i * PASO_MS).toISOString(),
    temperatura_interna: 4 + (i % 10) / 10,
    temperatura_ambiental: 21,
    humedad_ambiental: 55,
    apertura_refrigerador: false,
    estado_conectividad: 'online',
    nivel_riesgo: 'normal',
    riesgo_efectivo: 'normal',
    excursion_confirmada: false,
    origen: 'dispositivo',
    time_quality: 'synced',
  }) as LecturaTermica)
}

/** Lectura suelta del equipo con los campos de origen y hora que se indiquen. */
function lecturaSuelta(id: string, timestamp: string, extra: Partial<LecturaTermica>): LecturaTermica {
  return { ...lecturasDe('FARM-01-CDL', 1)[0], id, timestamp, ...extra } as LecturaTermica
}

const RETRASO_LLEGADA_MS = 168 * 3_600_000

const esManual = (l: LecturaTermica) => l.origen === 'manual'
const esSinHora = (l: LecturaTermica) => !esManual(l) && l.time_quality === 'unsynced' && !l.timestamp_estimado
const capturaMs = (l: LecturaTermica) => Date.parse(l.timestamp_estimado || l.timestamp)

/** Backend simulado con los filtros y la forma de respuesta del contrato real. */
function backendSimulado(todas: LecturaTermica[]) {
  const cotas = (params: Record<string, unknown>) => ({
    desde: params.desde ? Date.parse(String(params.desde)) : Number.NEGATIVE_INFINITY,
    hasta: params.hasta ? Date.parse(String(params.hasta)) : Number.POSITIVE_INFINITY,
  })
  const delEquipo = (params: Record<string, unknown>) => todas.filter((l) => !params.device_id || l.device_id === params.device_id)
  // contar()/listar(): hora de llegada, todos los orígenes.
  const porLlegada = (params: Record<string, unknown>) => {
    const { desde, hasta } = cotas(params)
    return delEquipo(params).filter((l) => Date.parse(l.timestamp) >= desde && Date.parse(l.timestamp) <= hasta)
  }
  // _filtro_captura(): hora de captura, con la llegada acotada.
  const porCaptura = (params: Record<string, unknown>) => {
    const { desde, hasta } = cotas(params)
    return delEquipo(params).filter((l) => {
      const llegada = Date.parse(l.timestamp)
      return llegada >= desde && capturaMs(l) >= desde && llegada <= hasta + RETRASO_LLEGADA_MS && capturaMs(l) <= hasta
    })
  }
  const respuestas: { serie: SerieTermica[] } = { serie: [] }
  const adaptador = instalarAdaptadorFalso((config: AxiosRequestConfig) => {
    const params = (config.params ?? {}) as Record<string, unknown>
    if (config.url === '/api/lecturas') {
      const filas = porLlegada(params).sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
      const offset = Number(params.offset ?? 0)
      const limite = Number(params.limite ?? 100)
      return { data: filas.slice(offset, offset + limite), headers: { 'x-total-count': String(filas.length) } }
    }
    if (config.url === '/api/lecturas/serie') {
      const enPeriodo = porCaptura(params)
      const filas = enPeriodo.filter((l) => !esManual(l) && !esSinHora(l))
      const temps = filas.map((l) => l.temperatura_interna as number)
      const est = filas.length
        ? { min: Math.min(...temps), max: Math.max(...temps), promedio: temps.reduce((a, b) => a + b, 0) / temps.length, n: temps.length }
        : { min: null, max: null, promedio: null, n: 0 }
      const serie = {
        device_id: String(params.device_id),
        desde: String(params.desde),
        hasta: String(params.hasta),
        bucket_segundos: 60,
        bucket_automatico: true,
        intervalo_reporte_segundos: 10,
        umbral_brecha_segundos: 30,
        total_lecturas: filas.length,
        lecturas_sin_hora: enPeriodo.filter(esSinHora).length,
        lecturas_manuales: enPeriodo.filter(esManual).length,
        buckets: filas.length
          ? [{ inicio: String(params.desde), fin: String(params.hasta), lecturas: filas.length, temperatura_interna: est, temperatura_ambiental: est, humedad_ambiental: est }]
          : [],
        brechas: [],
        resumen: { lecturas: filas.length, temperatura_interna: est, temperatura_ambiental: est, humedad_ambiental: est },
      } as unknown as SerieTermica
      respuestas.serie.push(serie)
      return { data: serie }
    }
    if (config.url === '/api/dispositivos/estado-operativo') {
      return { data: [...new Set(todas.map((l) => l.device_id))].map((id) => ({ id })) }
    }
    return { data: [] }
  })
  return { adaptador, respuestas }
}

// 90 min elegidos en el DatePicker: 08:00 a 09:30 (ambos extremos incluidos).
const RANGO = { desde: '2026-07-20T08:00:00.000Z', hasta: '2026-07-20T09:30:00.000Z' }
const EN_RANGO = (90 * 60_000) / PASO_MS + 1

describe('HU-36 esc. 1: rango personalizado — X-Total-Count frente a total_lecturas de la serie', () => {
  let backend: ReturnType<typeof backendSimulado> | undefined
  afterEach(() => backend?.adaptador.restaurar())

  it('con un equipo, el total de la tabla es el total de lecturas de la curva para el mismo periodo', async () => {
    backend = backendSimulado(lecturasDe('FARM-01-CDL', 8640))
    const { result } = renderHook(() => useHistorial({}, 15))
    await waitFor(() => expect(result.current.cargandoSerie).toBe(false))

    await act(async () => {
      await result.current.consultar({ device_id: 'FARM-01-CDL', ...RANGO })
    })
    await waitFor(() => expect(result.current.cargandoSerie).toBe(false))

    const tabla = backend.adaptador.peticiones.filter((p) => p.url === '/api/lecturas').at(-1)!
    const curva = backend.adaptador.peticiones.filter((p) => p.url === '/api/lecturas/serie').at(-1)!
    expect(existeRuta('get', tabla.url) && existeRuta('get', curva.url)).toBe(true)
    // Mismo periodo exacto en las dos peticiones.
    expect(tabla.params).toMatchObject({ device_id: 'FARM-01-CDL', ...RANGO, limite: '15', offset: '0' })
    expect(curva.params).toMatchObject({ device_id: 'FARM-01-CDL', ...RANGO })

    expect(result.current.total).toBe(EN_RANGO)
    expect(result.current.series).toHaveLength(1)
    expect(result.current.series[0].total_lecturas).toBe(result.current.total)
    expect(result.current.lecturas).toHaveLength(15)
    expect(result.current.periodo).toMatchObject({ ...RANGO, porDefecto: false })
    // La respuesta simulada cumple el esquema SerieTermicaResponse del backend.
    expect(errores(backend.respuestas.serie.at(-1), { $ref: '#/components/schemas/SerieTermicaResponse' })).toEqual([])
  })

  it('al cambiar de página se conserva el periodo y el total sigue cuadrando con la curva', async () => {
    backend = backendSimulado(lecturasDe('FARM-01-CDL', 8640))
    const { result } = renderHook(() => useHistorial({ device_id: 'FARM-01-CDL', ...RANGO }, 15))
    await waitFor(() => expect(result.current.cargandoSerie).toBe(false))

    await act(async () => {
      await result.current.irAPagina(3)
    })
    const pagina3 = backend.adaptador.peticiones.filter((p) => p.url === '/api/lecturas').at(-1)!
    expect(pagina3.params).toMatchObject({ ...RANGO, offset: '30' })
    expect(result.current.total).toBe(result.current.series[0].total_lecturas)
  })

  it('sin filtro de equipo, la suma de total_lecturas de las curvas es el X-Total-Count de la tabla', async () => {
    backend = backendSimulado([...lecturasDe('FARM-01-CDL', 8640), ...lecturasDe('FARM-02', 4000, 5_000)])
    const { result } = renderHook(() => useHistorial(RANGO, 15))
    await waitFor(() => expect(result.current.cargandoSerie).toBe(false))

    const suma = result.current.series.reduce((total, s) => total + s.total_lecturas, 0)
    expect(result.current.series.map((s) => s.device_id).sort()).toEqual(['FARM-01-CDL', 'FARM-02'])
    expect(result.current.total).toBe(suma)
    expect(result.current.total).toBe(EN_RANGO + 540)
  })

  it('con manuales y sin hora: X-Total-Count = total_lecturas + lecturas_sin_hora + lecturas_manuales', async () => {
    backend = backendSimulado([
      ...lecturasDe('FARM-01-CDL', 8640),
      lecturaSuelta('manual-1', '2026-07-20T08:30:00.000Z', { origen: 'manual', time_quality: null }),
      lecturaSuelta('sin-hora-1', '2026-07-20T09:00:00.000Z', { time_quality: 'unsynced', timestamp_estimado: null }),
      // Fuera del periodo: no cuenta en ninguno de los dos.
      lecturaSuelta('manual-fuera', '2026-07-20T10:00:00.000Z', { origen: 'manual', time_quality: null }),
    ])
    const { result } = renderHook(() => useHistorial({ device_id: 'FARM-01-CDL', ...RANGO }, 15))
    await waitFor(() => expect(result.current.cargandoSerie).toBe(false))

    const [serie] = result.current.series
    expect(serie).toMatchObject({ total_lecturas: EN_RANGO, lecturas_sin_hora: 1, lecturas_manuales: 1 })
    expect(result.current.total).toBe(EN_RANGO + 2)
    expect(result.current.total).toBe(serie.total_lecturas + serie.lecturas_sin_hora + serie.lecturas_manuales)
    // La diferencia es la que el Historial explica bajo la curva («N sin hora», «N manuales»).
    expect(lecturasNoDibujadas(result.current.series)).toEqual({ sinHora: 1, manuales: 1 })
    expect(errores(backend.respuestas.serie.at(-1), { $ref: '#/components/schemas/SerieTermicaResponse' })).toEqual([])
  })

  /**
   * Brecha conocida del backend (no del frontend): la tabla filtra por hora de
   * LLEGADA y la curva por hora de CAPTURA. Una lectura `unsynced` reanclada
   * capturada dentro del periodo pero llegada después de «hasta» (vaciado del
   * buffer) la cuenta la curva y no la tabla. Esta prueba fija el contrato
   * actual; si el backend pasa a filtrar la tabla por captura, debe cambiar.
   */
  it('contrato actual: una lectura reanclada que llega después de «hasta» la cuenta la curva y no la tabla', async () => {
    backend = backendSimulado([
      ...lecturasDe('FARM-01-CDL', 8640),
      lecturaSuelta('reanclada-1', '2026-07-20T11:00:00.000Z', {
        time_quality: 'unsynced',
        timestamp_estimado: '2026-07-20T08:45:05.000Z',
      }),
    ])
    const { result } = renderHook(() => useHistorial({ device_id: 'FARM-01-CDL', ...RANGO }, 15))
    await waitFor(() => expect(result.current.cargandoSerie).toBe(false))

    const [serie] = result.current.series
    expect(serie.total_lecturas).toBe(EN_RANGO + 1)
    expect(result.current.total).toBe(EN_RANGO)
    expect(serie.total_lecturas + serie.lecturas_sin_hora + serie.lecturas_manuales - result.current.total).toBe(1)
  })
})

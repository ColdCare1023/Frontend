import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ubicacionesDelReporte, useReportesBPA, type ReporteBPA } from '@/application/hooks/useReportesBPA'
import { instalarAdaptadorFalso } from '@/tests/ayudas'

/** Mismas claves que la sección de ubicación del PDF (exportar_reporte_bpa_pdf.py). */
const UBICACION = {
  ubicacion_periodo: 'Estante 2',
  ubicacion_inicio_periodo: 'Estante 1',
  fecha_instalacion_periodo: '2026-11-01',
  observaciones_instalacion_periodo: null,
  instalado_por_periodo: '7f1c2d3e-0000-4000-8000-000000000001',
  instalado_por_nombre: 'Ana Admin',
  cambios_ubicacion: [{ campo: 'ubicacion', valor_anterior: 'Estante 1', valor_nuevo: 'Estante 2', created_at: '2026-11-10T10:00:00Z' }],
  cambios_historial_total: 3,
  cambios_posteriores_al_periodo: 0,
}

const LECTURA = {
  id: 'l-1',
  device_id: 'FARM-01-CDL',
  timestamp: '2026-11-15T12:00:00Z',
  temperatura_interna: 4.5,
  temperatura_ambiental: 20.1,
  humedad_ambiental: 55,
  apertura_refrigerador: false,
  riesgo_efectivo: 'normal',
}

function reporte(extra: Record<string, unknown> = {}) {
  return {
    device_id: 'FARM-01-CDL',
    fecha_desde: '2026-11-01T05:00:00Z',
    fecha_hasta: '2026-11-30T04:59:59Z',
    lecturas: [LECTURA],
    alertas: [],
    registros_trazabilidad: [],
    ...extra,
  }
}

/**
 * HU-51 esc. 4: el JSON /api/reportes/bpa trae (backend G3) un objeto opcional
 * `ubicacion` por dispositivo con las claves del PDF. Las exportaciones JSON y
 * CSV de la pantalla Reportes lo incluyen; sin él (backend desplegado
 * anterior) salen como siempre.
 */
describe('Reporte BPA — ubicación del sensor en las exportaciones (HU-51 esc. 4)', () => {
  let adaptador: ReturnType<typeof instalarAdaptadorFalso> | null = null
  let archivos: Blob[] = []

  beforeEach(() => {
    archivos = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      archivos.push(blob as Blob)
      return 'blob:prueba'
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  })
  afterEach(() => {
    adaptador?.restaurar()
    adaptador = null
  })

  async function generarCon(datos: unknown) {
    adaptador = instalarAdaptadorFalso(() => ({ data: datos }))
    const hook = renderHook(() => useReportesBPA())
    await act(async () => {
      await hook.result.current.generar('2026-11-01', '2026-11-29', 'FARM-01-CDL')
    })
    return hook
  }

  const texto = (blob: Blob) =>
    new Promise<string>((resolver) => {
      const lector = new FileReader()
      lector.onload = () => resolver(String(lector.result))
      lector.readAsText(blob)
    })

  it('lee la ubicación del reporte de un equipo y la de cada equipo de una lista', () => {
    expect(ubicacionesDelReporte(reporte({ ubicacion: UBICACION }) as unknown as ReporteBPA).get('FARM-01-CDL')).toMatchObject({ ubicacion_periodo: 'Estante 2' })
    const varios = reporte({ device_id: null, dispositivos: [{ device_id: 'FARM-01-CDL', ubicacion: UBICACION }, { device_id: 'FARM-02', ubicacion: null }] })
    const mapa = ubicacionesDelReporte(varios as unknown as ReporteBPA)
    expect([...mapa.keys()]).toEqual(['FARM-01-CDL'])
    expect(ubicacionesDelReporte(reporte() as unknown as ReporteBPA).size).toBe(0)
  })

  it('el JSON exportado conserva la ubicación que envía el backend', async () => {
    const { result } = await generarCon(reporte({ ubicacion: UBICACION }))
    act(() => result.current.descargarJson())
    const json = JSON.parse(await texto(archivos[0]))
    expect(json.ubicacion).toEqual(UBICACION)
  })

  it('el CSV ubica cada lectura en el punto vigente en su instante, según cambios_ubicacion', async () => {
    // El cambio Estante 1 → Estante 2 es del 10/11 a las 10:00 UTC.
    const antes = { ...LECTURA, id: 'l-0', timestamp: '2026-11-05T12:00:00Z' }
    const justo = { ...LECTURA, id: 'l-justo', timestamp: '2026-11-10T10:00:00Z' }
    const { result } = await generarCon(reporte({ ubicacion: UBICACION, lecturas: [antes, justo, LECTURA] }))
    act(() => result.current.descargarCsv())
    const [cabecera, ...filas] = (await texto(archivos[0])).replace(/^\uFEFF/, '').split('\r\n')
    expect(cabecera.split(';').at(-1)).toBe('Ubicación del sensor en el periodo')
    expect(filas.map((f) => f.split(';').at(-1))).toEqual(['Estante 1', 'Estante 2', 'Estante 2'])
  })

  it('con la forma del backend (lista `dispositivos`) ubica cada lectura según su equipo', async () => {
    const otro = { ...LECTURA, id: 'l-2', device_id: 'FARM-02', timestamp: '2026-11-03T12:00:00Z' }
    const temprana = { ...LECTURA, id: 'l-0', timestamp: '2026-11-03T12:00:00Z' }
    const { result } = await generarCon(
      reporte({
        device_id: null,
        lecturas: [temprana, otro, LECTURA],
        dispositivos: [
          { device_id: 'FARM-01-CDL', ubicacion: UBICACION },
          { device_id: 'FARM-02', ubicacion: { ...UBICACION, ubicacion_periodo: 'Cámara B', ubicacion_inicio_periodo: 'Cámara B', cambios_ubicacion: [] } },
        ],
      }),
    )
    act(() => result.current.descargarCsv())
    const [, ...filas] = (await texto(archivos[0])).replace(/^\uFEFF/, '').split('\r\n')
    expect(filas.map((f) => f.split(';').at(-1))).toEqual(['Estante 1', 'Cámara B', 'Estante 2'])
  })

  it('sin cambios con fecha en el periodo, cada lectura lleva la ubicación del periodo', async () => {
    const { result } = await generarCon(
      reporte({ ubicacion: { ...UBICACION, ubicacion_inicio_periodo: 'Estante 2', cambios_ubicacion: [] } }),
    )
    act(() => result.current.descargarCsv())
    const [, fila] = (await texto(archivos[0])).replace(/^\uFEFF/, '').split('\r\n')
    expect(fila.split(';').at(-1)).toBe('Estante 2')
  })

  it('sin ubicación (backend anterior) el CSV sale como siempre', async () => {
    const { result } = await generarCon(reporte())
    act(() => result.current.descargarCsv())
    const [cabecera, fila] = (await texto(archivos[0])).replace(/^\uFEFF/, '').split('\r\n')
    expect(cabecera.split(';')).toHaveLength(7)
    expect(fila.split(';')).toHaveLength(7)
  })
})

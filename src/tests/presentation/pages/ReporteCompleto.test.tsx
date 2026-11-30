import { act, render, renderHook, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { nombreArchivoReporte, useReportesBPA, type ReporteBPA } from '@/application/hooks/useReportesBPA'
import { ResumenReporte } from '@/presentation/pages/reportes/ResumenReporte'
import { instalarAdaptadorFalso } from '@/tests/ayudas'

/**
 * HU-38: en producción el nodo reporta cada 10 s (~60 000 lecturas por
 * semana). El backend calcula el resumen del periodo COMPLETO con agregados
 * SQL y solo recorta el listado por fila del JSON. La pantalla no debe decir
 * «Reporte incompleto» en ese caso: usa el resumen y avisa, en una línea, del
 * recorte del JSON. El CSV se descarga completo desde el servidor.
 */

const DESDE = '2026-11-23T05:00:00Z'
const HASTA = '2026-11-30T04:59:59Z'

const RESUMEN = {
  completo: true,
  total_lecturas: 60_480,
  lecturas_con_temperatura: 60_480,
  lecturas_en_rango: 60_330,
  lecturas_fuera_rango: 150,
  lecturas_bajo_rango: 50,
  lecturas_sobre_rango: 100,
  lecturas_sin_hora: 0,
  porcentaje_en_rango: 99.75,
  temp_minima: 1,
  temp_maxima: 9.5,
  temp_promedio: 5.4,
  por_nivel: { normal: 60_330, excursion_critica: 150 },
  total_alertas: 3,
  alertas_por_nivel: { excursion_critica: 2, riesgo_preventivo: 1 },
  alertas_por_estado: { pendiente: 1, atendida: 2 },
  total_registros_trazabilidad: 60_600,
  ultima_verificacion: { realizada_en: '2026-11-29 10:00 UTC', resultado: 'integra' },
  acciones_correctivas: 2,
  incidentes: 1,
  brechas: { total: 2, segundos: 5400, abiertas: 0 },
  tiempo: {
    desde: DESDE,
    hasta: HASTA,
    en_rango_segundos: 590_000,
    fuera_segundos: 1500,
    sin_datos_segundos: 13_299,
  },
  por_equipo: [],
  serie: {
    desde: DESDE,
    hasta: HASTA,
    intervalo_segundos: 7200,
    puntos: [
      { device_id: 'FARM-01-CDL', inicio: '2026-11-23T06:00:00Z', lecturas: 720, media: 5, minimo: 4, maximo: 6 },
      { device_id: 'FARM-01-CDL', inicio: '2026-11-23T08:00:00Z', lecturas: 720, media: 6, minimo: 1, maximo: 9.5 },
    ],
  },
}

const lectura = (i: number) => ({
  id: `l-${i}`,
  device_id: 'FARM-01-CDL',
  timestamp: new Date(Date.parse('2026-11-29T00:00:00Z') + i * 10_000).toISOString(),
  temperatura_interna: 5,
})

const REPORTE = {
  device_id: 'FARM-01-CDL',
  fecha_desde: DESDE,
  fecha_hasta: HASTA,
  // El listado por fila viene recortado (aquí, unas pocas como muestra).
  lecturas: Array.from({ length: 5 }, (_, i) => lectura(i)),
  alertas: [],
  registros_trazabilidad: [],
  truncado: true,
  lecturas_truncadas: true,
  alertas_truncadas: false,
  trazabilidad_truncada: true,
  limite_por_coleccion: 10_000,
  resumen: RESUMEN,
  resumen_completo: true,
} as unknown as ReporteBPA

function montar(reporte: ReporteBPA) {
  render(
    <ResumenReporte
      reporte={reporte}
      cargando={false}
      mensajeError={null}
      origen="usuario"
      generacion={1}
      desactualizada={null}
      descargandoPdf={false}
      onPdf={vi.fn()}
      onCsv={vi.fn()}
      onJson={vi.fn()}
      onReintentar={vi.fn()}
    />,
  )
}

describe('Reporte con más de 10 000 lecturas (HU-38)', () => {
  it('con el resumen del periodo completo no dice «Reporte incompleto»', () => {
    montar(REPORTE)
    expect(screen.queryByText(/reporte incompleto/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('los totales son los del periodo completo, no los del listado recortado', () => {
    montar(REPORTE)
    const cifras = screen.getByText('Lecturas').closest('dl') as HTMLElement
    expect(within(cifras).getAllByText(/60[.,\s]?480/).length).toBeGreaterThan(0)
    expect(within(cifras).getAllByText(/60[.,\s]?600/).length).toBeGreaterThan(0)
  })

  it('declara fuera de rango, tramos sin datos, incidentes, acciones e integridad del periodo', () => {
    montar(REPORTE)
    expect(screen.getByText('Fuera de 2–8 °C').nextSibling).toHaveTextContent('150 lecturas (50 bajo, 100 sobre)')
    expect(screen.getByText('Tramos sin datos').nextSibling).toHaveTextContent(/^2 · 1\s?h 30\s?min$/)
    expect(screen.getByText('Incidentes').nextSibling).toHaveTextContent('1')
    expect(screen.getByText('Acciones correctivas').nextSibling).toHaveTextContent('2')
    expect(screen.getByText('Integridad').nextSibling).toHaveTextContent('Íntegra (2026-11-29 10:00 UTC)')
  })

  it('dice en una línea que solo el JSON está recortado', () => {
    montar(REPORTE)
    expect(
      screen.getByText(/El JSON lista solo los últimos 10[.,\s]?000 registros de cada tipo\. El resumen, el PDF y el CSV usan todo el periodo\./),
    ).toBeInTheDocument()
  })

  it('sin listado recortado no muestra la nota', () => {
    montar({ ...REPORTE, truncado: false, lecturas_truncadas: false, trazabilidad_truncada: false } as ReporteBPA)
    expect(screen.queryByText(/El JSON lista solo/)).not.toBeInTheDocument()
  })

  it('el CSV completo no se llama «parcial»; el JSON recortado sí', () => {
    expect(nombreArchivoReporte(REPORTE, 'csv')).toBe('reporte-bpa-2026-11-23-2026-11-30.csv')
    expect(nombreArchivoReporte(REPORTE, 'json')).toBe('reporte-bpa-2026-11-23-2026-11-30-parcial.json')
  })

  it('un backend anterior (sin resumen) y recortado sigue avisando que está incompleto', () => {
    montar({ ...REPORTE, resumen: undefined, resumen_completo: undefined } as ReporteBPA)
    expect(screen.getByRole('alert')).toHaveTextContent(/reporte incompleto/i)
  })
})

describe('Alertas del periodo: nivel, estado y horas, sin repetir la frase de riesgo', () => {
  it('ninguna fila repite «La temperatura salió del rango…»', () => {
    const alertas = ['a', 'b', 'c'].map((id, i) => ({
      id,
      device_id: 'FARM-01-CDL',
      nivel_riesgo: 'excursion_critica',
      estado: i === 0 ? 'pendiente' : 'atendida',
      mensaje: 'Excursión crítica: la temperatura está fuera del rango 2-8 C.',
      created_at: `2026-11-29T0${i}:00:00Z`,
      capturada_en: `2026-11-29T0${i}:00:00Z`,
    }))
    montar({ ...REPORTE, alertas } as unknown as ReporteBPA)
    const tabla = screen.getByRole('table')
    expect(within(tabla).getAllByRole('row')).toHaveLength(4)
    expect(tabla).not.toHaveTextContent(/salió del rango/i)
    expect(within(tabla).getAllByText('Fuera de rango')).toHaveLength(3)
    expect(within(tabla).getByText('Pendiente')).toBeInTheDocument()
  })
})

describe('useReportesBPA: CSV completo desde el servidor (HU-38)', () => {
  let adaptador: ReturnType<typeof instalarAdaptadorFalso> | null = null
  beforeEach(() => {
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:prueba')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  })
  afterEach(() => {
    adaptador?.restaurar()
    adaptador = null
    vi.restoreAllMocks()
  })

  it('con resumen completo descarga /api/reportes/bpa/csv con el periodo del reporte', async () => {
    adaptador = instalarAdaptadorFalso((config) =>
      config.url === '/api/reportes/bpa/csv' ? { data: new Blob(['fecha;equipo\r\n']) } : { data: REPORTE },
    )
    const { result } = renderHook(() => useReportesBPA())
    await act(async () => {
      await result.current.generar('2026-11-23', '2026-11-29')
    })
    await act(async () => {
      result.current.descargarCsv()
    })
    const peticion = adaptador.ultima()
    expect(peticion.url).toBe('/api/reportes/bpa/csv')
    expect(peticion.params).toMatchObject({ fecha_desde: DESDE, fecha_hasta: HASTA, device_id: 'FARM-01-CDL', idioma: 'es' })
  })
})

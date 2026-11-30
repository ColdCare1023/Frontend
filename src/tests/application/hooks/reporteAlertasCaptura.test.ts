import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { alertasPorCaptura, useReportesBPA, type ReporteBPA } from '@/application/hooks/useReportesBPA'
import { fechaHora } from '@/lib/formato'
import { instalarAdaptadorFalso } from '@/tests/ayudas'

/**
 * HU-38 esc. 3: el reporte ancla cada alerta en la hora de CAPTURA de su
 * lectura inicial (`capturada_en`, aditivo en AlertaResponse del reporte BPA),
 * no en la hora en que el backend la registró. Una lectura diferida del buffer
 * puede registrarse horas después de capturarse: el CSV y la pantalla deben
 * mostrar la hora de captura para no desplazar la excursión.
 */
const ALERTA_BASE = {
  reading_id: 'l-1',
  device_id: 'FARM-01-CDL',
  mensaje: 'Temperatura fuera del rango 2-8 °C',
  revisada: false,
  revisada_por: null,
  reconocida_en: null,
  atendida_en: null,
}
// Capturada a las 03:10 (buffer), registrada a las 09:00 al reconectar.
const DIFERIDA = {
  ...ALERTA_BASE,
  id: 'al-diferida',
  nivel_riesgo: 'excursion_critica',
  estado: 'pendiente',
  created_at: '2026-11-10T09:00:00Z',
  capturada_en: '2026-11-10T03:10:00Z',
}
const EN_VIVO = {
  ...ALERTA_BASE,
  id: 'al-viva',
  device_id: 'FARM-02',
  nivel_riesgo: 'riesgo_preventivo',
  estado: 'atendida',
  created_at: '2026-11-10T05:00:05Z',
  capturada_en: '2026-11-10T05:00:00Z',
}
// Backend anterior: sin `capturada_en` (no se inventa la hora de captura).
const SIN_CAPTURA = {
  ...ALERTA_BASE,
  id: 'al-antigua',
  nivel_riesgo: 'excursion_critica',
  estado: 'reconocida',
  created_at: '2026-11-10T07:00:00Z',
}

function reporte(alertas: unknown[]) {
  return {
    device_id: null,
    fecha_desde: '2026-11-10T05:00:00Z',
    fecha_hasta: '2026-11-11T04:59:59Z',
    lecturas: [],
    alertas,
    registros_trazabilidad: [],
  }
}

describe('alertasPorCaptura (HU-38 esc. 3)', () => {
  it('ordena por hora de captura y, sin ella, por la de registro', () => {
    const orden = alertasPorCaptura(reporte([SIN_CAPTURA, EN_VIVO, DIFERIDA]) as unknown as ReporteBPA).map((a) => a.id)
    expect(orden).toEqual(['al-diferida', 'al-viva', 'al-antigua'])
  })
})

describe('Reporte BPA — CSV con la hora de captura de cada alerta (HU-38 esc. 3)', () => {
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

  const texto = (blob: Blob) =>
    new Promise<string>((resolver) => {
      const lector = new FileReader()
      lector.onload = () => resolver(String(lector.result))
      lector.readAsText(blob)
    })

  async function csvDe(datos: unknown): Promise<string[]> {
    adaptador = instalarAdaptadorFalso(() => ({ data: datos }))
    const { result } = renderHook(() => useReportesBPA())
    await act(async () => {
      await result.current.generar('2026-11-10', '2026-11-10')
    })
    act(() => result.current.descargarCsv())
    return (await texto(archivos[0])).replace(/^\uFEFF/, '').split('\r\n')
  }

  it('añade la sección de alertas con hora de captura y de registro, en orden de captura', async () => {
    const lineas = await csvDe(reporte([SIN_CAPTURA, EN_VIVO, DIFERIDA]))
    const inicio = lineas.indexOf('Alertas del periodo')
    expect(inicio).toBeGreaterThan(0)
    expect(lineas[inicio - 1]).toBe('')
    const [cabecera, ...filas] = lineas.slice(inicio + 1)
    expect(cabecera.split(';')).toEqual(['Hora de captura', 'Hora de registro', 'Equipo', 'Nivel de riesgo', 'Estado'])
    expect(filas).toHaveLength(3)
    const columnas = filas.map((f) => f.split(';'))
    expect(columnas[0]).toEqual([fechaHora(DIFERIDA.capturada_en), fechaHora(DIFERIDA.created_at), 'FARM-01-CDL', 'Excursión crítica', 'Pendiente'])
    expect(columnas[1][0]).toBe(fechaHora(EN_VIVO.capturada_en))
    // Sin `capturada_en` la celda queda vacía: el CSV no presenta el registro como captura.
    expect(columnas[2][0]).toBe('')
    expect(columnas[2][1]).toBe(fechaHora(SIN_CAPTURA.created_at))
  })

  it('sin alertas el CSV sigue siendo solo de lecturas', async () => {
    const lineas = await csvDe(reporte([]))
    expect(lineas).not.toContain('Alertas del periodo')
    expect(lineas).toHaveLength(1)
  })
})

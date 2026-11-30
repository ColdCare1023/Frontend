import { describe, expect, it } from 'vitest'

import type { LecturaTermica } from '@/domain/entities/LecturaTermica'
import { csvReporteDemo, resumenReporteDemo } from '@/infrastructure/demo/reporteDemo'

/** HU-38 en la demostración: el mismo resumen completo que el backend. */
const DESDE = '2026-11-23T00:00:00Z'
const HASTA = '2026-11-30T00:00:00Z'
const lecturas = Array.from({ length: 60_480 }, (_, i) => ({
  id: `l-${i}`,
  device_id: i % 2 ? 'FARM-01-CDL' : 'FARM-02-CDL',
  timestamp: new Date(Date.parse(DESDE) + i * 10_000).toISOString(),
  temperatura_interna: i % 1000 === 0 ? 9.5 : 5,
  temperatura_ambiental: 21,
  humedad_ambiental: 50,
  apertura_refrigerador: false,
})) as unknown as LecturaTermica[]

describe('resumenReporteDemo', () => {
  it('cubre todas las lecturas de una semana a 10 s, rápido', () => {
    const inicio = performance.now()
    const resumen = resumenReporteDemo(lecturas, [], 0, DESDE, HASTA)
    expect(performance.now() - inicio).toBeLessThan(2000)
    expect(resumen.total_lecturas).toBe(60_480)
    expect(resumen.lecturas_fuera_rango).toBe(61)
    expect(resumen.temp_maxima).toBe(9.5)
    expect(resumen.por_equipo).toHaveLength(2)
    expect(resumen.serie.puntos.reduce((s, p) => s + (p.lecturas as number), 0)).toBe(60_480)
  })

  it('el CSV de la demo lleva una fila por lectura', () => {
    const csv = csvReporteDemo(lecturas.slice(0, 100), 'es')
    expect(csv.trim().split('\r\n')).toHaveLength(101)
  })
})

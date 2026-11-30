import { describe, expect, it } from 'vitest'

import { periodoCurvaDeFiltro } from '@/domain/value-objects/PeriodoCurva'

/**
 * HU-31 esc. 4: periodo de la curva a partir de las fechas del panel de
 * filtros (HU-36). Con solo «Desde» el periodo queda ABIERTO (hasta ahora):
 * si se fijara `hasta` = instante de aplicar, la curva quedaba congelada
 * (sin lecturas en vivo ni refresco) aunque el texto dice «hasta ahora».
 */
describe('periodoCurvaDeFiltro (HU-31 esc. 4)', () => {
  const AHORA = Date.parse('2026-11-12T20:00:00.000Z')

  it('con «Desde» y «Hasta» devuelve un periodo cerrado', () => {
    expect(periodoCurvaDeFiltro('2026-11-10T08:00:00.000Z', '2026-11-11T08:00:00.000Z', AHORA)).toEqual({
      desde: '2026-11-10T08:00:00.000Z',
      hasta: '2026-11-11T08:00:00.000Z',
    })
  })

  it('con solo «Desde» el periodo queda abierto hasta ahora (hasta = null)', () => {
    expect(periodoCurvaDeFiltro('2026-11-10T08:00:00.000Z', undefined, AHORA)).toEqual({
      desde: '2026-11-10T08:00:00.000Z',
      hasta: null,
    })
  })

  it('con solo «Hasta», las 24 h previas', () => {
    expect(periodoCurvaDeFiltro(undefined, '2026-11-11T08:00:00.000Z', AHORA)).toEqual({
      desde: '2026-11-10T08:00:00.000Z',
      hasta: '2026-11-11T08:00:00.000Z',
    })
  })

  it('sin fechas, con fechas inválidas o invertidas, null (ventana móvil)', () => {
    expect(periodoCurvaDeFiltro(undefined, undefined, AHORA)).toBeNull()
    expect(periodoCurvaDeFiltro('no-es-fecha', undefined, AHORA)).toBeNull()
    expect(periodoCurvaDeFiltro('2026-11-12T08:00:00.000Z', '2026-11-11T08:00:00.000Z', AHORA)).toBeNull()
    // «Desde» en el futuro: nada que mostrar hasta ahora.
    expect(periodoCurvaDeFiltro('2026-11-13T08:00:00.000Z', undefined, AHORA)).toBeNull()
  })
})

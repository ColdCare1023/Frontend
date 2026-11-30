import { SERIE_VENTANA_POR_DEFECTO_MS } from '@/domain/entities/SerieTermica'

/**
 * HU-31 esc. 4: periodo fijo de la curva del monitoreo, elegido con las
 * fechas del panel de filtros (HU-36). Sin él, la curva usa su ventana móvil
 * (1 h, 24 h por defecto o 7 d). Instantes en ISO-8601 (UTC).
 *
 * `hasta: null` es un periodo ABIERTO («desde esa fecha hasta ahora»): la
 * curva sigue recibiendo lecturas en vivo y la serie agregada se refresca.
 */
export interface PeriodoCurva {
  desde: string
  hasta: string | null
}

/**
 * Periodo de la curva para las fechas de un filtro (`datetime-local` o ISO).
 * Mismo criterio que el Historial (`periodoEfectivo`): con solo «desde», hasta
 * ahora (abierto, `hasta: null`); con solo «hasta», las 24 h previas. Sin
 * fechas (o inválidas, invertidas o con «desde» en el futuro), null: la curva
 * vuelve a su ventana.
 */
export function periodoCurvaDeFiltro(desde?: string, hasta?: string, ahora = Date.now()): PeriodoCurva | null {
  if (!desde && !hasta) return null
  const hastaMs = hasta ? new Date(hasta).getTime() : ahora
  const desdeMs = desde ? new Date(desde).getTime() : hastaMs - SERIE_VENTANA_POR_DEFECTO_MS
  if (!Number.isFinite(desdeMs) || !Number.isFinite(hastaMs) || desdeMs > hastaMs) return null
  return { desde: new Date(desdeMs).toISOString(), hasta: hasta ? new Date(hastaMs).toISOString() : null }
}

/** Fin efectivo del periodo en ms: el `hasta` fijado o, si está abierto, `ahora`. */
export function hastaDePeriodoMs(periodo: PeriodoCurva, ahora = Date.now()): number {
  return periodo.hasta !== null ? Date.parse(periodo.hasta) : ahora
}

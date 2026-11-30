import { SERIE_VENTANA_POR_DEFECTO_MS } from '@/domain/entities/SerieTermica'

/**
 * HU-31 esc. 4: periodo fijo de la curva del monitoreo, elegido con las
 * fechas del panel de filtros (HU-36). Sin él, la curva usa su ventana móvil
 * (1 h, 24 h por defecto o 7 d). Instantes en ISO-8601 (UTC).
 */
export interface PeriodoCurva {
  desde: string
  hasta: string
}

/**
 * Periodo de la curva para las fechas de un filtro (`datetime-local` o ISO).
 * Mismo criterio que el Historial (`periodoEfectivo`): con solo «desde», hasta
 * ahora; con solo «hasta», las 24 h previas. Sin fechas (o inválidas), null:
 * la curva vuelve a su ventana.
 */
export function periodoCurvaDeFiltro(desde?: string, hasta?: string, ahora = Date.now()): PeriodoCurva | null {
  if (!desde && !hasta) return null
  const hastaMs = hasta ? new Date(hasta).getTime() : ahora
  const desdeMs = desde ? new Date(desde).getTime() : hastaMs - SERIE_VENTANA_POR_DEFECTO_MS
  if (!Number.isFinite(desdeMs) || !Number.isFinite(hastaMs) || desdeMs > hastaMs) return null
  return { desde: new Date(desdeMs).toISOString(), hasta: new Date(hastaMs).toISOString() }
}

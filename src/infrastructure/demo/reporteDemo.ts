import type { AlertaTermica } from '@/domain/entities/AlertaTermica'
import type { LecturaTermica } from '@/domain/entities/LecturaTermica'
import { RANGO_TERMICO } from '@/domain/value-objects/NivelRiesgo'
import { numeroCsv, textoCsv } from '@/lib/csv'
import { tiempoEnRango } from '@/lib/resumenReporte'

/**
 * Demo de HU-38: el mismo `resumen` que el backend calcula con agregados SQL
 * (`resumen_periodo.py`), aquí sobre TODAS las lecturas en memoria de la
 * demostración, y el CSV completo de `GET /api/reportes/bpa/csv`.
 */

const INTERVALOS = [300, 600, 900, 1800, 3600, 7200, 10_800, 21_600, 43_200, 86_400, 172_800, 604_800]

function intervaloCurva(desde: string, hasta: string): number {
  const segundos = Math.max(1, (Date.parse(hasta) - Date.parse(desde)) / 1000)
  const crudo = Math.ceil(segundos / 120)
  return INTERVALOS.find((i) => i >= crudo) ?? INTERVALOS[INTERVALOS.length - 1]
}

const enRango = (t: number) => t >= RANGO_TERMICO.minimo && t <= RANGO_TERMICO.maximo

function estadisticas(lecturas: readonly LecturaTermica[]) {
  const temps = lecturas.map((l) => l.temperatura_interna).filter((t): t is number => typeof t === 'number')
  return {
    total_lecturas: lecturas.length,
    lecturas_con_temperatura: temps.length,
    lecturas_en_rango: temps.filter(enRango).length,
    lecturas_bajo_rango: temps.filter((t) => t < RANGO_TERMICO.minimo).length,
    lecturas_sobre_rango: temps.filter((t) => t > RANGO_TERMICO.maximo).length,
    temp_minima: temps.length ? temps.reduce((a, b) => Math.min(a, b)) : null,
    temp_maxima: temps.length ? temps.reduce((a, b) => Math.max(a, b)) : null,
    temp_promedio: temps.length ? temps.reduce((s, t) => s + t, 0) / temps.length : null,
  }
}

function tiempo(lecturas: readonly LecturaTermica[], desde: string, hasta: string) {
  const ahora = Date.now()
  const calculado = tiempoEnRango(lecturas, desde, hasta, { ahora })
  return {
    desde,
    hasta: new Date(Math.min(Date.parse(hasta), ahora)).toISOString(),
    en_rango_segundos: calculado.enRango / 1000,
    fuera_segundos: calculado.fuera / 1000,
    sin_datos_segundos: calculado.sinDatos / 1000,
  }
}

export function resumenReporteDemo(
  lecturas: readonly LecturaTermica[],
  alertas: readonly AlertaTermica[],
  registros: number,
  desde: string,
  hasta: string,
) {
  const generales = estadisticas(lecturas)
  const porEquipo = new Map<string, LecturaTermica[]>()
  for (const l of lecturas) {
    const lista = porEquipo.get(l.device_id)
    if (lista) lista.push(l)
    else porEquipo.set(l.device_id, [l])
  }
  const intervalo = intervaloCurva(desde, hasta)
  const puntos: Record<string, unknown>[] = []
  for (const [device_id, delEquipo] of porEquipo) {
    const tramos = new Map<number, number[]>()
    for (const l of delEquipo) {
      if (typeof l.temperatura_interna !== 'number') continue
      const indice = Math.floor(Date.parse(l.timestamp) / 1000 / intervalo)
      const tramo = tramos.get(indice)
      if (tramo) tramo.push(l.temperatura_interna)
      else tramos.set(indice, [l.temperatura_interna])
    }
    for (const [indice, temps] of [...tramos.entries()].sort(([a], [b]) => a - b)) {
      puntos.push({
        device_id,
        inicio: new Date(indice * intervalo * 1000).toISOString(),
        lecturas: temps.length,
        lecturas_con_temperatura: temps.length,
        media: temps.reduce((s, t) => s + t, 0) / temps.length,
        minimo: Math.min(...temps),
        maximo: Math.max(...temps),
        fuera_de_rango: temps.filter((t) => !enRango(t)).length,
      })
    }
  }
  const contar = (clave: (a: AlertaTermica) => string | null | undefined) => {
    const conteo: Record<string, number> = {}
    for (const a of alertas) {
      const k = clave(a)
      if (k) conteo[k] = (conteo[k] ?? 0) + 1
    }
    return conteo
  }
  return {
    completo: true,
    ...generales,
    lecturas_fuera_rango: generales.lecturas_bajo_rango + generales.lecturas_sobre_rango,
    lecturas_sin_hora: 0,
    porcentaje_en_rango: generales.lecturas_con_temperatura
      ? (generales.lecturas_en_rango / generales.lecturas_con_temperatura) * 100
      : 0,
    por_nivel: {},
    total_alertas: alertas.length,
    alertas_por_nivel: contar((a) => a.nivel_riesgo),
    alertas_por_estado: contar((a) => a.estado),
    total_registros_trazabilidad: registros,
    ultima_verificacion: null,
    // La demostración no simula estas fuentes: se declaran no disponibles.
    acciones_correctivas: null,
    incidentes: null,
    brechas: null,
    tiempo: tiempo(lecturas, desde, hasta),
    por_equipo: [...porEquipo.entries()].map(([device_id, delEquipo]) => ({
      device_id,
      ...estadisticas(delEquipo),
      tiempo: tiempo(delEquipo, desde, hasta),
    })),
    serie: { desde, hasta, intervalo_segundos: intervalo, puntos },
  }
}

/** CSV completo de la demostración (mismas columnas que el del backend). */
export function csvReporteDemo(lecturas: readonly LecturaTermica[], idioma: string): string {
  const en = idioma === 'en'
  const cabecera = en
    ? ['Date & time', 'Device', 'Internal temp. (°C)', 'Room temp. (°C)', 'Humidity (%)', 'Door', 'Risk', 'Source']
    : ['Fecha y hora', 'Equipo', 'Temp. interna (°C)', 'Temp. ambiente (°C)', 'Humedad (%)', 'Puerta', 'Riesgo', 'Origen']
  const puerta = (v: boolean | null | undefined) =>
    v == null ? (en ? 'Unavailable' : 'No disponible') : v ? (en ? 'Open' : 'Abierta') : en ? 'Closed' : 'Cerrada'
  const filas = [...lecturas]
    .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))
    .map((l) =>
      [
        textoCsv(l.timestamp),
        textoCsv(l.device_id),
        numeroCsv(l.temperatura_interna, 1),
        numeroCsv(l.temperatura_ambiental, 1),
        numeroCsv(l.humedad_ambiental, 0),
        textoCsv(puerta(l.apertura_refrigerador)),
        textoCsv(l.riesgo_efectivo ?? ''),
        textoCsv(l.origen === 'manual' ? 'Manual' : en ? 'Node' : 'Nodo'),
      ].join(';'),
    )
  return '﻿' + [cabecera.map(textoCsv).join(';'), ...filas].join('\r\n') + '\r\n'
}

import { useCallback, useRef, useState } from 'react'
import axios from 'axios'

import type { AlertaTermica } from '@/domain/entities/AlertaTermica'
import type { LecturaTermica } from '@/domain/entities/LecturaTermica'
import type { RegistroTrazabilidad } from '@/domain/entities/RegistroTrazabilidad'
import { apiClient } from '@/infrastructure/api/apiClient'
import i18n from '@/infrastructure/i18n'
import { numeroCsv, textoCsv } from '@/lib/csv'
import { fechaHora } from '@/lib/formato'

function descargarBlob(contenido: BlobPart, tipo: string, nombre: string): void {
  const blob = new Blob([contenido], { type: tipo })
  const url = URL.createObjectURL(blob)
  const enlace = document.createElement('a')
  enlace.href = url
  enlace.download = nombre
  enlace.click()
  // Revocar en el mismo tick puede cancelar la descarga en algunos navegadores.
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

/**
 * Tope de amplitud del periodo. Debe coincidir con `MAX_DIAS_RANGO_REPORTE`
 * del backend (`reportes_router.py`), que responde 400 por encima de este
 * valor. Se replica aquí para poder avisar antes de gastar la petición —y la
 * cuota— en algo que se sabe que va a ser rechazado.
 */
export const MAX_DIAS_RANGO_REPORTE = 366

export type ErrorReporte = 'rango_invertido' | 'periodo_excesivo' | 'cuota' | 'generico'

/**
 * Instantes locales de inicio y fin del día.
 *
 * `new Date('2026-01-15')` se interpreta como medianoche **UTC**, mientras que
 * `new Date('2026-01-15T23:59:59')` se interpreta como hora **local**. El hook
 * mezclaba ambas formas, así que en Lima (UTC−5) el inicio del periodo caía a
 * las 19:00 del día anterior y el fin era correcto. Mientras el backend
 * ignoraba las fechas (hallazgo S-03 del backend) el desfase no se notaba;
 * ahora que las respeta, un reporte «del 15 de enero» arrastraría cinco horas
 * del día 14 y las atribuiría al periodo declarado.
 */
function inicioDelDiaLocal(fecha: string): string {
  const [anio, mes, dia] = fecha.split('-').map(Number)
  return new Date(anio, mes - 1, dia, 0, 0, 0, 0).toISOString()
}

function finDelDiaLocal(fecha: string): string {
  const [anio, mes, dia] = fecha.split('-').map(Number)
  return new Date(anio, mes - 1, dia, 23, 59, 59, 999).toISOString()
}

/** Días completos entre dos fechas `YYYY-MM-DD`, en el calendario local. */
export function diasDeRango(desde: string, hasta: string): number {
  const [a1, m1, d1] = desde.split('-').map(Number)
  const [a2, m2, d2] = hasta.split('-').map(Number)
  const ms = Date.UTC(a2, m2 - 1, d2) - Date.UTC(a1, m1 - 1, d1)
  return Math.round(ms / 86_400_000)
}

/**
 * Motivo por el que el backend rechazaría el periodo, o `null` si es válido.
 * Refleja las dos validaciones de `_validar_rango()`.
 */
export function validarRango(desde: string, hasta: string): ErrorReporte | null {
  const dias = diasDeRango(desde, hasta)
  if (dias < 0) return 'rango_invertido'
  if (dias > MAX_DIAS_RANGO_REPORTE) return 'periodo_excesivo'
  return null
}

/** 429: el endpoint tiene cuota propia por usuario (10/min). */
function clasificarFallo(err: unknown): ErrorReporte {
  if (axios.isAxiosError(err) && err.response?.status === 429) return 'cuota'
  return 'generico'
}

/** Cambio de ubicación dentro del periodo (`CambioUbicacionReporteResponse`). */
export interface CambioUbicacionReporte {
  valor_anterior?: string | null
  valor_nuevo?: string | null
  created_at: string
}

/**
 * HU-51 esc. 4: ubicación e instalación VIGENTES DURANTE el periodo de un
 * equipo, con las mismas claves que la sección de ubicación del PDF
 * (`exportar_reporte_bpa_pdf.py`). Todas opcionales: el backend desplegado
 * puede no enviarlas todavía.
 */
export interface UbicacionReporte {
  ubicacion_periodo?: string | null
  ubicacion_inicio_periodo?: string | null
  fecha_instalacion_periodo?: string | null
  observaciones_instalacion_periodo?: string | null
  instalado_por_periodo?: string | null
  instalado_por_nombre?: string | null
  cambios_ubicacion?: CambioUbicacionReporte[]
  cambios_historial_total?: number
  cambios_posteriores_al_periodo?: number
}

const esObjeto = (valor: unknown): valor is Record<string, unknown> =>
  typeof valor === 'object' && valor !== null && !Array.isArray(valor)

/**
 * HU-51 esc. 4: ubicación por equipo que trae el reporte JSON. Se lee el
 * objeto opcional `ubicacion` del reporte de un equipo (`device_id`) y el de
 * cada entrada por dispositivo (`{ device_id, ubicacion }`) de una lista del
 * reporte. Sin ninguno (backend anterior) el mapa queda vacío.
 */
/**
 * HU-38 esc. 3: alertas del reporte en orden de hora de captura de su lectura
 * inicial (`capturada_en`); sin ella (backend anterior), por la de registro.
 */
export function alertasPorCaptura(reporte: ReporteBPA): AlertaTermica[] {
  const instante = (alerta: AlertaTermica) => Date.parse(alerta.capturada_en ?? alerta.created_at ?? '') || 0
  return [...reporte.alertas].sort((a, b) => instante(a) - instante(b))
}

export function ubicacionesDelReporte(reporte: ReporteBPA): Map<string, UbicacionReporte> {
  const mapa = new Map<string, UbicacionReporte>()
  const crudo = reporte as unknown as Record<string, unknown>
  if (reporte.device_id && esObjeto(crudo.ubicacion)) mapa.set(reporte.device_id, crudo.ubicacion as UbicacionReporte)
  for (const valor of Object.values(crudo)) {
    if (!Array.isArray(valor)) continue
    for (const entrada of valor) {
      if (esObjeto(entrada) && typeof entrada.device_id === 'string' && esObjeto(entrada.ubicacion) && !mapa.has(entrada.device_id)) {
        mapa.set(entrada.device_id, entrada.ubicacion as UbicacionReporte)
      }
    }
  }
  return mapa
}

/** Ubicación vigente en el periodo; si cambió dentro de él, «inicio → fin» (como el PDF). */
export function textoUbicacion(ubicacion: UbicacionReporte | null | undefined): string {
  if (!ubicacion) return ''
  const fin = ubicacion.ubicacion_periodo ?? ''
  const inicio = ubicacion.ubicacion_inicio_periodo ?? ''
  return inicio && fin && inicio !== fin ? `${inicio} → ${fin}` : fin || inicio
}

/** Cambios del periodo con fecha legible, en orden cronológico. */
export function cambiosDelPeriodo(ubicacion: UbicacionReporte | null | undefined): CambioUbicacionReporte[] {
  const cambios = Array.isArray(ubicacion?.cambios_ubicacion) ? ubicacion.cambios_ubicacion : []
  return cambios
    .filter((c) => esObjeto(c) && typeof c.created_at === 'string' && !Number.isNaN(Date.parse(c.created_at)))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
}

/**
 * HU-51 esc. 4: punto de medición vigente en `instante`. Antes del primer
 * cambio del periodo rige la ubicación del inicio; desde cada cambio, su
 * `valor_nuevo` (un cambio en el mismo instante ya rige, como en el backend).
 * Sin cambios con fecha, la ubicación del periodo.
 */
export function ubicacionEnInstante(ubicacion: UbicacionReporte | null | undefined, instante: string): string {
  const cambios = cambiosDelPeriodo(ubicacion)
  const t = Date.parse(instante)
  if (!ubicacion || cambios.length === 0 || Number.isNaN(t)) return textoUbicacion(ubicacion)
  let vigente = ubicacion.ubicacion_inicio_periodo ?? cambios[0].valor_anterior ?? ''
  for (const cambio of cambios) {
    if (Date.parse(cambio.created_at) > t) break
    vigente = cambio.valor_nuevo ?? ''
  }
  return vigente
}

/** HU-38: tiempo del periodo dentro y fuera de 2–8 °C y sin datos (segundos). */
export interface TiempoResumenReporte {
  desde: string
  hasta: string
  en_rango_segundos: number
  fuera_segundos: number
  sin_datos_segundos: number
}

export interface EquipoResumenReporte {
  device_id: string
  total_lecturas: number
  lecturas_con_temperatura: number
  lecturas_en_rango: number
  lecturas_bajo_rango: number
  lecturas_sobre_rango: number
  temp_minima?: number | null
  temp_maxima?: number | null
  temp_promedio?: number | null
  tiempo?: TiempoResumenReporte | null
}

export interface PuntoSerieReporte {
  device_id: string
  inicio: string
  lecturas: number
  media?: number | null
  minimo?: number | null
  maximo?: number | null
  fuera_de_rango?: number
}

/**
 * HU-38 (`ResumenReporteBPAResponse`): cifras del periodo COMPLETO, calculadas
 * en el backend con agregados SQL. No dependen del tope de filas de los
 * listados `lecturas`, `alertas` y `registros_trazabilidad`.
 */
export interface ResumenReporteBPA {
  completo: boolean
  total_lecturas: number
  lecturas_con_temperatura: number
  lecturas_en_rango: number
  lecturas_fuera_rango: number
  lecturas_bajo_rango: number
  lecturas_sobre_rango: number
  lecturas_sin_hora?: number
  porcentaje_en_rango: number
  temp_minima?: number | null
  temp_maxima?: number | null
  temp_promedio?: number | null
  total_alertas: number
  alertas_por_nivel: Record<string, number>
  alertas_por_estado: Record<string, number>
  total_registros_trazabilidad: number
  ultima_verificacion?: { realizada_en: string; resultado: string } | null
  /** null: la fuente no está disponible (no es cero). */
  acciones_correctivas?: number | null
  incidentes?: number | null
  brechas?: { total: number; segundos: number; abiertas?: number } | null
  tiempo: TiempoResumenReporte
  por_equipo: EquipoResumenReporte[]
  serie: { desde: string; hasta: string; intervalo_segundos: number; puntos: PuntoSerieReporte[] }
}

/** Resumen del periodo completo, si el backend lo envía (aditivo). */
export function resumenCompleto(reporte: ReporteBPA): ResumenReporteBPA | null {
  return reporte.resumen_completo && reporte.resumen ? reporte.resumen : null
}

/**
 * El resumen está incompleto solo si el backend no envió el resumen del
 * periodo (backend anterior) y recortó algún listado: entonces las cifras
 * salen de filas recortadas.
 */
export function resumenParcial(reporte: ReporteBPA): boolean {
  return !resumenCompleto(reporte) && Boolean(reporte.truncado)
}

export interface ReporteBPA {
  device_id: string | null
  fecha_desde: string
  fecha_hasta: string
  lecturas: LecturaTermica[]
  alertas: AlertaTermica[]
  registros_trazabilidad: RegistroTrazabilidad[]
  // RF-13: el backend corta cada colección en `limite_por_coleccion` y lo
  // declara aquí. Un reporte truncado no puede presentarse como completo.
  truncado?: boolean
  lecturas_truncadas?: boolean
  alertas_truncadas?: boolean
  trazabilidad_truncada?: boolean
  limite_por_coleccion?: number | null
  /** HU-51 esc. 4: ubicación del equipo en el periodo (backend con G3). */
  ubicacion?: UbicacionReporte | null
  /** HU-51 esc. 4 (aditivo, G3): ubicación del periodo por equipo del reporte. */
  dispositivos?: { device_id: string; ubicacion?: UbicacionReporte | null }[]
  /** HU-38 (aditivo): resumen del periodo completo (agregados SQL). */
  resumen?: ResumenReporteBPA | null
  resumen_completo?: boolean
}

/**
 * Nombre del archivo exportado; un archivo recortado lo dice en el nombre. El
 * CSV del servidor (backend con resumen completo) lleva todas las lecturas.
 */
export function nombreArchivoReporte(reporte: ReporteBPA, extension: 'csv' | 'json'): string {
  const periodo = `${reporte.fecha_desde.slice(0, 10)}-${reporte.fecha_hasta.slice(0, 10)}`
  const parcial = extension === 'csv' && resumenCompleto(reporte) ? false : Boolean(reporte.truncado)
  return `reporte-bpa-${periodo}${parcial ? '-parcial' : ''}.${extension}`
}

/** Zona horaria del navegador para las horas del CSV del servidor. */
function zonaDelNavegador(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined
  } catch {
    return undefined
  }
}

/** Periodo del reporte mostrado: el PDF y la vista lo usan, no el formulario. */
export interface PeriodoReporte {
  desde: string
  hasta: string
  deviceId?: string
}

export type OrigenReporte = 'auto' | 'usuario'

export function useReportesBPA() {
  const [reporte, setReporte] = useState<ReporteBPA | null>(null)
  const [generando, setGenerando] = useState(false)
  const [error, setError] = useState<ErrorReporte | null>(null)
  const [descargandoPdf, setDescargandoPdf] = useState(false)
  const [descargandoCsv, setDescargandoCsv] = useState(false)
  const [periodo, setPeriodo] = useState<PeriodoReporte | null>(null)
  const [origen, setOrigen] = useState<OrigenReporte | null>(null)
  const [generacion, setGeneracion] = useState(0)
  const ultimaPeticion = useRef<{ desde: string; hasta: string; deviceId?: string; origen: OrigenReporte } | null>(null)
  const controlador = useRef<AbortController | null>(null)

  const generar = useCallback(
    async (desde: string, hasta: string, deviceId?: string, opciones: { origen?: OrigenReporte } = {}) => {
      const origenPeticion = opciones.origen ?? 'usuario'
      // Se comprueba antes de salir a la red: el endpoint tiene cuota propia
      // (10 peticiones por minuto y usuario), así que gastar un intento en algo
      // que el backend va a rechazar con 400 penaliza al usuario dos veces.
      const invalido = validarRango(desde, hasta)
      if (invalido) {
        setError(invalido)
        return
      }
      ultimaPeticion.current = { desde, hasta, deviceId, origen: origenPeticion }
      // Una generación nueva cancela la anterior: la vista nunca mezcla dos periodos.
      controlador.current?.abort()
      const actual = new AbortController()
      controlador.current = actual
      setGenerando(true)
      setError(null)
      try {
        const params: Record<string, string> = {
          fecha_desde: inicioDelDiaLocal(desde),
          fecha_hasta: finDelDiaLocal(hasta),
        }
        if (deviceId) params.device_id = deviceId
        const { data } = await apiClient.get<ReporteBPA>('/api/reportes/bpa', { params, signal: actual.signal })
        if (actual.signal.aborted) return
        setReporte(data)
        setPeriodo({ desde, hasta, ...(deviceId ? { deviceId } : {}) })
        setOrigen(origenPeticion)
        setGeneracion((n) => n + 1)
      } catch (err) {
        if (actual.signal.aborted || axios.isCancel(err)) return
        setError(clasificarFallo(err))
      } finally {
        if (controlador.current === actual) {
          controlador.current = null
          setGenerando(false)
        }
      }
    },
    [],
  )

  /** Repite la última petición (cuota agotada, fallo de red). */
  const reintentar = useCallback(() => {
    const ultima = ultimaPeticion.current
    if (!ultima) return
    void generar(ultima.desde, ultima.hasta, ultima.deviceId, { origen: ultima.origen })
  }, [generar])

  const descargarJson = useCallback(() => {
    if (!reporte) return
    descargarBlob(JSON.stringify(reporte, null, 2), 'application/json', nombreArchivoReporte(reporte, 'json'))
  }, [reporte])

  /**
   * HU-38: con el backend nuevo el CSV lo transmite el servidor con TODAS las
   * lecturas del periodo (cursor por lotes), no las filas recortadas del JSON.
   */
  const descargarCsvCompleto = useCallback(async (actual: ReporteBPA) => {
    setDescargandoCsv(true)
    setError(null)
    try {
      const params: Record<string, string> = {
        fecha_desde: actual.fecha_desde,
        fecha_hasta: actual.fecha_hasta,
        idioma: i18n.resolvedLanguage === 'en' ? 'en' : 'es',
      }
      const zona = zonaDelNavegador()
      if (zona) params.zona = zona
      if (actual.device_id) params.device_id = actual.device_id
      const { data } = await apiClient.get<Blob>('/api/reportes/bpa/csv', { params, responseType: 'blob' })
      descargarBlob(data, 'text/csv;charset=utf-8', nombreArchivoReporte(actual, 'csv'))
    } catch (err) {
      setError(clasificarFallo(err))
    } finally {
      setDescargandoCsv(false)
    }
  }, [])

  const descargarCsv = useCallback(() => {
    if (!reporte) return
    if (resumenCompleto(reporte)) {
      void descargarCsvCompleto(reporte)
      return
    }
    const t = i18n.t.bind(i18n)
    const cabecera = [
      t('historial.fecha'),
      t('historial.dispositivo'),
      `${t('historial.tempInterna')} (°C)`,
      `${t('historial.tempAmbiental')} (°C)`,
      `${t('historial.humedad')} (%)`,
      t('historial.puerta'),
      t('historial.riesgo'),
    ]
    // HU-51 esc. 4: con la ubicación del backend, cada lectura lleva su punto
    // de medición vigente en su instante (según `cambios_ubicacion`). Sin
    // ella (backend anterior), el CSV no cambia.
    const ubicaciones = ubicacionesDelReporte(reporte)
    const conUbicacion = ubicaciones.size > 0
    if (conUbicacion) cabecera.push(t('reportes.ubicacionPeriodo'))
    // FE-010: los textos se neutralizan; las temperaturas (posiblemente
    // negativas) salen como números, sin prefijo que las convierta en texto.
    const filas = reporte.lecturas.map((l) =>
      [
        textoCsv(fechaHora(l.timestamp)),
        textoCsv(l.device_id),
        numeroCsv(l.temperatura_interna, 1),
        numeroCsv(l.temperatura_ambiental, 1),
        numeroCsv(l.humedad_ambiental, 0),
        textoCsv(
          l.apertura_refrigerador === null
            ? t('dashboard.puertaSinSensor')
            : l.apertura_refrigerador
              ? t('dashboard.puertaAbierta')
              : t('dashboard.puertaCerrada'),
        ),
        // HU-34: un reporte de cumplimiento no puede presentar la clase
        // cruda de la IA como si fuera el veredicto — es `riesgo_efectivo`.
        textoCsv(l.riesgo_efectivo ? t(`riesgo.${l.riesgo_efectivo}`) : ''),
        ...(conUbicacion ? [textoCsv(ubicacionEnInstante(ubicaciones.get(l.device_id), l.timestamp))] : []),
      ].join(';'),
    )
    // HU-38 esc. 3: con alertas, una segunda sección (tras una línea vacía)
    // con la hora de CAPTURA de cada una y, aparte, la de registro. Sin
    // `capturada_en` (backend anterior) la celda de captura queda vacía: el
    // registro no se presenta como captura.
    const alertas = alertasPorCaptura(reporte)
    const seccionAlertas = alertas.length === 0 ? [] : [
      '',
      textoCsv(t('reportes.alertasPeriodo.titulo')),
      [
        t('reportes.alertasPeriodo.horaCaptura'),
        t('reportes.alertasPeriodo.horaRegistro'),
        t('historial.dispositivo'),
        t('reportes.alertasPeriodo.nivel'),
        t('reportes.alertasPeriodo.estado'),
      ].map(textoCsv).join(';'),
      ...alertas.map((a) =>
        [
          textoCsv(a.capturada_en ? fechaHora(a.capturada_en) : ''),
          textoCsv(a.created_at ? fechaHora(a.created_at) : ''),
          textoCsv(a.device_id),
          textoCsv(t(`riesgo.${a.nivel_riesgo}`)),
          textoCsv(t(`alertas.estadoAlerta.${a.estado}`)),
        ].join(';'),
      ),
    ]
    // BOM UTF-8 + separador ';' para que Excel en español lo abra directo.
    const csv = '\uFEFF' + [cabecera.map(textoCsv).join(';'), ...filas, ...seccionAlertas].join('\r\n')
    descargarBlob(csv, 'text/csv;charset=utf-8', nombreArchivoReporte(reporte, 'csv'))
  }, [reporte, descargarCsvCompleto])

  // RF-13 / HU-38: el PDF lo compone el backend, no el navegador. Es la única
  // forma de que el documento incluya el veredicto de integridad de la cadena
  // SHA-256 calculado sobre los registros reales — un PDF armado en el cliente
  // solo podría copiar lo que ya se le entregó, y no probaría nada.
  const descargarPdf = useCallback(
    async (desdeArg?: string, hastaArg?: string, deviceIdArg?: string) => {
      // Sin argumentos usa el periodo del reporte mostrado, no el que se haya
      // editado después en el formulario.
      const desde = desdeArg ?? periodo?.desde
      const hasta = hastaArg ?? periodo?.hasta
      const deviceId = desdeArg === undefined ? periodo?.deviceId : deviceIdArg
      if (!desde || !hasta) return
      const invalido = validarRango(desde, hasta)
      if (invalido) {
        setError(invalido)
        return
      }
      setDescargandoPdf(true)
      setError(null)
      try {
        const params: Record<string, string> = {
          fecha_desde: inicioDelDiaLocal(desde),
          fecha_hasta: finDelDiaLocal(hasta),
        }
        if (deviceId) params.device_id = deviceId
        const { data } = await apiClient.get<Blob>('/api/reportes/bpa/pdf', {
          params,
          responseType: 'blob',
        })
        descargarBlob(data, 'application/pdf', `reporte-bpa-${desde}-${hasta}.pdf`)
      } catch (err) {
        setError(clasificarFallo(err))
      } finally {
        setDescargandoPdf(false)
      }
    },
    [periodo],
  )

  return {
    reporte,
    generando,
    error,
    descargandoPdf,
    descargandoCsv,
    periodo,
    origen,
    generacion,
    generar,
    reintentar,
    descargarJson,
    descargarCsv,
    descargarPdf,
  }
}

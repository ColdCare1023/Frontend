import {
  AxiosError,
  type AxiosAdapter,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from 'axios'

import type { AlertaTermica } from '@/domain/entities/AlertaTermica'
import {
  brechasRecientes,
  CAPACIDAD_BUFFER_LITTLEFS,
  INTERVALO_REPORTE_POR_DEFECTO,
  umbralSilencioSegundos,
  type BufferLittleFS,
  type Dispositivo,
  type HistorialConfiguracion,
  type IncidenteOperativo,
} from '@/domain/entities/Dispositivo'
import { estadoRiesgoDe, type LecturaTermica } from '@/domain/entities/LecturaTermica'
import { MOTIVOS_DESACTIVACION, type Usuario } from '@/domain/entities/Usuario'
import type { Rol } from '@/domain/value-objects/Rol'
import { ROLES } from '@/domain/value-objects/Rol'
import { problemaPassword } from '@/domain/value-objects/politicaPassword'
import {
  completarLecturaDemo,
  crearTokenDemo,
  estadoDemo,
  forzarPuertaDemo,
  generarLecturaEnVivo,
  generarLecturasBuffer,
  METRICAS_IA_DEMO,
  simularRelojSinSincronizarDemo,
} from './datosDemo'
import { CODIGO_VERIFICACION_DEMO, EVENTO_SSE_DEMO } from './constantesDemo'
import { estadoServicioDemo } from './estadoServicioDemo'
import { csvReporteDemo, resumenReporteDemo } from './reporteDemo'
import { calcularSerieDemo } from './serieDemo'
import {
  activarVersionDemo,
  desactivarVersionDemo,
  estadoPreventivoDemo,
  listarVersionesDemo,
  modeloNoDisponibleDemo,
  registrarVersionDemo,
  registroActivoEnDemo,
} from './versionesModeloDemo'

// Flujos que tienen estado propio del adapter durante la sesión demo.
const historialConfiguracionDemo = new Map<string, HistorialConfiguracion[]>(semillaHistorialConfiguracion())
const registrosAisladosDemo = new Set<string>()
const registrosCorrompidosDemo = new Set<string>()
const intentosLoginDemo = new Map<string, { cantidad: number; inicio: number; bloqueadoHasta: number }>()
let siguienteCambioDemo = 1

/*
 * Códigos de verificación (docs/operacion/CODIGOS_VERIFICACION.md del
 * backend): la demo se comporta como OTP_LOGIN_ENABLED=true, pero el código es
 * siempre CODIGO_VERIFICACION_DEMO y la pantalla lo muestra. Los botones de
 * rol (`X-Demo-Acceso-Rapido`) siguen entrando con un clic.
 */
const VIGENCIA_CODIGO_DEMO_S = 600
const ESPERA_REENVIO_DEMO_S = 30
const MAX_INTENTOS_CODIGO_DEMO = 5
const desafiosDemo = new Map<string, { email: string; expiraEn: number; reenviarDesde: number; intentos: number }>()
/** Solo en memoria, durante el uso de la demo. */
const passwordsDemo = new Map<string, string>()

/**
 * HU-49: historia de configuración de partida (instalación, responsable,
 * calibración e intervalo), para que la vista del auditor muestre vigencias.
 */
function semillaHistorialConfiguracion(): Array<[string, HistorialConfiguracion[]]> {
  const dia = 24 * 60 * 60 * 1000
  const hace = (dias: number) => new Date(Date.now() - dias * dia).toISOString()
  const cambio = (id: string, device: string, campo: string, anterior: string | null, nuevo: string, dias: number, actor = 'u-02') => ({
    id: `cfg-semilla-${id}`,
    device_id: device,
    campo,
    valor_anterior: anterior,
    valor_nuevo: nuevo,
    actor_id: actor,
    created_at: hace(dias),
  })
  const farm1 = [
    cambio('1', 'FARM-01-CDL', 'intervalo_reporte_segundos (administrador)', '60', '30', 30),
    cambio('2', 'FARM-01-CDL', 'numero_certificado_calibracion', 'CAL-2025-0388', 'CAL-2026-0412', 186, 'u-01'),
    cambio('3', 'FARM-01-CDL', 'fecha_ultima_calibracion', '2025-05-10', '2026-05-12', 186, 'u-01'),
    cambio('4', 'FARM-01-CDL', 'ubicacion', 'Almacén', 'Sala de dispensación', 90),
    cambio('5', 'FARM-01-CDL', 'responsable_nombre', null, 'Farmacéutica Demo', 119),
    cambio('6', 'FARM-01-CDL', 'ubicacion', null, 'Almacén', 120),
  ]
  const farm2 = [cambio('7', 'FARM-02-CDL', 'ubicacion', null, 'Almacén', 7)]
  return [['FARM-01-CDL', farm1], ['FARM-02-CDL', farm2]]
}

/** Mismas categorías que `CATEGORIAS_HISTORIAL` del backend (HU-49). */
const CATEGORIA_CAMPO_DEMO: Record<string, string> = {
  ubicacion: 'instalacion',
  fecha_instalacion: 'instalacion',
  observaciones_instalacion: 'instalacion',
  instalado_por: 'instalacion',
  fecha_ultima_calibracion: 'calibracion',
  numero_certificado_calibracion: 'calibracion',
  fecha_proxima_calibracion: 'calibracion',
  margen_aviso_calibracion_dias: 'calibracion',
  observaciones_calibracion: 'calibracion',
  responsable_nombre: 'responsable',
  responsable_contacto: 'responsable',
  responsable_email: 'responsable',
  responsable_telefono: 'responsable',
  intervalo_reporte_segundos: 'intervalo',
  sensores_habilitados: 'sensores',
  baja: 'reemplazo',
  reemplazado_por: 'reemplazo',
  reemplaza_a: 'reemplazo',
}

/** HU-49 esc. 2: campo base, origen, categoría, vigencia y nombre del actor (como el backend). */
function describirHistorialDemo(filas: HistorialConfiguracion[], params: Record<string, string>): HistorialConfiguracion[] {
  const descritas = filas.map((fila) => {
    const conOrigen = /^([a-z_]+) \(([^)]+)\)$/.exec(fila.campo)
    const campoBase = conOrigen ? conOrigen[1] : fila.campo
    return {
      ...fila,
      campo_base: campoBase,
      origen: conOrigen ? conOrigen[2] : null,
      categoria: CATEGORIA_CAMPO_DEMO[campoBase] ?? 'otro',
      vigente_desde: fila.created_at,
      vigente_hasta: null as string | null,
      actor_nombre: fila.actor_id ? (estadoDemo.usuarios.find((u) => u.id === fila.actor_id)?.nombre ?? null) : null,
    }
  })
  const siguiente = new Map<string, string>()
  for (const fila of [...descritas].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))) {
    fila.vigente_hasta = siguiente.get(fila.campo_base) ?? null
    siguiente.set(fila.campo_base, fila.created_at)
  }
  const desde = params.desde ? Date.parse(params.desde) : Number.NEGATIVE_INFINITY
  const hasta = params.hasta ? Date.parse(params.hasta) : Number.POSITIVE_INFINITY
  return descritas
    .filter((f) => !params.categoria || f.categoria === params.categoria)
    .filter((f) => !params.campo || f.campo_base === params.campo)
    .filter((f) => Date.parse(f.created_at) >= desde && Date.parse(f.created_at) <= hasta)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
}

function enmascararEmailDemo(email: string): string {
  const [local, dominio] = email.split('@')
  return `${local.slice(0, 1)}***@${dominio ?? ''}`
}

function passwordDemoVigente(email: string): string {
  return passwordsDemo.get(email) ?? 'demo-2026'
}

function respuestaSesionDemo(usuario: Usuario) {
  return {
    access_token: crearTokenDemo(usuario.email),
    token_type: 'bearer',
    require_password_change: Boolean(usuario.debe_cambiar_password),
    require_privacy_consent: false,
  }
}

function respuestaDesafioDemo(desafio: string, email: string, ahora: number) {
  const registro = desafiosDemo.get(desafio)
  return {
    access_token: null,
    token_type: 'bearer',
    require_privacy_consent: false,
    require_password_change: false,
    requiere_codigo: true,
    desafio,
    email_enmascarado: enmascararEmailDemo(email),
    expira_en_segundos: registro ? Math.max(0, Math.round((registro.expiraEn - ahora) / 1000)) : VIGENCIA_CODIGO_DEMO_S,
    reenviar_en_segundos: ESPERA_REENVIO_DEMO_S,
  }
}
let cadenaComprometidaDemo = false

function registrarAuditoriaDemo(
  accion: string,
  recurso: string,
  usuarioId: string | null,
  resultado: string,
  detalle: Record<string, unknown> | null = null,
): void {
  estadoDemo.auditoria.unshift({
    id: `au-demo-${Date.now()}-${estadoDemo.auditoria.length}`,
    usuario_id: usuarioId,
    accion,
    recurso,
    detalle,
    resultado,
    ip_origen: '198.51.100.10',
    created_at: new Date().toISOString(),
  })
}

/**
 * Adapter de Axios para el modo demostración: intercepta cada request del
 * apiClient y responde con los datos simulados en memoria. Los hooks y las
 * páginas no cambian en absoluto — creen hablar con el backend real.
 */


/**
 * Compone un PDF válido en el navegador para el modo demostración.
 *
 * The demo PDF uses browser-simulated records. It must never claim a verified
 * integrity result; production report generation remains a backend concern.
 */
function pdfDemostracion(params: Record<string, string>): Blob {
  const desde = (params.fecha_desde ?? '').slice(0, 10)
  const hasta = (params.fecha_hasta ?? '').slice(0, 10)
  const dentroDelPeriodo = (timestamp: string | null) =>
    timestamp !== null && timestamp >= (params.fecha_desde ?? '') && timestamp <= (params.fecha_hasta ?? '\uffff')
  const coincideEquipo = (deviceId: string | null) => !params.device_id || deviceId === params.device_id
  const lecturas = estadoDemo.lecturas
    .filter((lectura) => dentroDelPeriodo(lectura.timestamp) && coincideEquipo(lectura.device_id))
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
  const alertas = estadoDemo.alertas
    .filter((alerta) => dentroDelPeriodo(alerta.created_at) && coincideEquipo(alerta.device_id))
    .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''))
  const trazabilidad = estadoDemo.trazabilidad
    .filter((registro) => dentroDelPeriodo(registro.timestamp) && coincideEquipo(registro.device_id))
  const alertasPorId = new Map(estadoDemo.alertas.map((alerta) => [alerta.id, alerta]))
  const acciones = estadoDemo.acciones.filter((accion) => {
    const alerta = alertasPorId.get(accion.alert_id)
    return dentroDelPeriodo(accion.created_at) && coincideEquipo(alerta?.device_id ?? null)
  })
  const temperaturas = lecturas
    .map((lectura) => lectura.temperatura_interna)
    .filter((temperatura): temperatura is number => temperatura !== null)
  const minimo = temperaturas.length ? Math.min(...temperaturas) : null
  const maximo = temperaturas.length ? Math.max(...temperaturas) : null
  const promedio = temperaturas.length
    ? temperaturas.reduce((total, temperatura) => total + temperatura, 0) / temperaturas.length
    : null

  // PDF uses WinAnsi for Helvetica. Convert text to one-byte hex strings so
  // accented Spanish labels keep valid stream lengths and cross-reference offsets.
  const extras: Record<string, number> = {
    '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87,
    'ˆ': 0x88, '‰': 0x89, 'Š': 0x8a, '‹': 0x8b, 'Œ': 0x8c, 'Ž': 0x8e, '‘': 0x91,
    '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '˜': 0x98,
    '™': 0x99, 'š': 0x9a, '›': 0x9b, 'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f,
  }
  const hex = (value: string) => `<${Array.from(value).map((char) => {
    const code = extras[char] ?? char.codePointAt(0) ?? 0x3f
    return (code <= 0xff ? code : 0x3f).toString(16).padStart(2, '0')
  }).join('')}>`
  const ops: string[] = []
  const fill = (color: string, x: number, y: number, w: number, h: number) => ops.push(`${color} rg ${x} ${y} ${w} ${h} re f`)
  const stroke = (color: string, x1: number, y1: number, x2: number, y2: number, width = 1) =>
    ops.push(`${color} RG ${width} w ${x1} ${y1} m ${x2} ${y2} l S`)
  const text = (value: string, x: number, y: number, size = 10, color = '0.06 0.09 0.16', bold = false) => {
    ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${color} rg ${x} ${y} Td ${hex(value)} Tj ET`)
  }
  const circle = (x: number, y: number, radius: number, color: string) => {
    const c = radius * 0.55228475
    ops.push(`${color} rg ${x + radius} ${y} m ${x + radius} ${y + c} ${x + c} ${y + radius} ${x} ${y + radius} c ${x - c} ${y + radius} ${x - radius} ${y + c} ${x - radius} ${y} c ${x - radius} ${y - c} ${x - c} ${y - radius} ${x} ${y - radius} c ${x + c} ${y - radius} ${x + radius} ${y - c} ${x + radius} ${y} c f`)
  }
  const fecha = (value: string | null) => value ? value.slice(0, 16).replace('T', ' ') : '—'
  const temp = (value: number | null) => value === null ? '—' : `${value.toFixed(1)} °C`

  // Calm, branded report: clear period, measured counts, temperature context,
  // recent records, alert summary, and a truthful demo-data notice.
  fill('0.96 0.97 0.99', 0, 0, 595, 842)
  fill('0.04 0.36 1.00', 0, 830, 595, 12)
  ops.push('0.00 0.82 1.00 RG 2.5 w 1 J 45.4 781.5 m 45.4 793.7 51.4 802.1 60 802.1 c S')
  ops.push('0.04 0.36 1.00 RG 2.5 w 1 J 60 802.1 m 65.2 802.1 69.2 798.8 71.4 793.5 c S')
  ops.push('1.00 0.48 0.64 RG 2.5 w 1 J 71.4 793.5 m 73.4 789.8 74.6 785.5 74.6 781.5 c S')
  stroke('0.04 0.36 1.00', 60, 793.5, 60, 784.8, 2.4)
  circle(60, 782.5, 4.5, '0.04 0.36 1.00')
  stroke('0.00 0.82 1.00', 60, 786.5, 60, 793, 1.2)
  text('Cold', 88, 793, 18, '0.06 0.09 0.16', true)
  text('Care', 128, 793, 18, '0.04 0.36 1.00', true)
  text('MONITOREO DE CADENA DE FRÍO', 88, 778, 7.5, '0.28 0.36 0.48', true)
  fill('1.00 0.94 0.96', 437, 780, 116, 22)
  text('DEMOSTRACIÓN', 451, 788, 8, '0.56 0.16 0.30', true)

  text('INFORME DE CUMPLIMIENTO · CADENA DE FRÍO', 42, 744, 7.5, '0.04 0.36 1.00', true)
  text('Reporte de monitoreo', 42, 720, 23, '0.06 0.09 0.16', true)
  text('Resumen del periodo y evidencia térmica del dispositivo seleccionado.', 42, 699, 10, '0.28 0.36 0.48')

  fill('1 1 1', 42, 636, 511, 48)
  fill('0.04 0.36 1.00', 42, 636, 3, 48)
  text('PERIODO', 58, 665, 7.5, '0.35 0.42 0.53', true)
  text(`${desde} — ${hasta}`, 58, 648, 10, '0.06 0.09 0.16', true)
  stroke('0.85 0.89 0.94', 334, 646, 334, 674, 0.7)
  text('DISPOSITIVO', 352, 665, 7.5, '0.35 0.42 0.53', true)
  text(params.device_id || 'Todos los equipos', 352, 648, 10, '0.06 0.09 0.16', true)

  const kpis: Array<[string, number, number]> = [
    ['LECTURAS', lecturas.length, 42],
    ['ALERTAS', alertas.length, 172],
    ['ACCIONES', acciones.length, 302],
    ['TRAZABILIDAD', trazabilidad.length, 432],
  ]
  const kpiColors = ['0.04 0.36 1.00', '1.00 0.48 0.64', '0.00 0.70 0.85', '0.16 0.22 0.32']
  for (const [index, [label, value, x]] of kpis.entries()) {
    fill('1 1 1', x, 556, 121, 62)
    fill('0.85 0.89 0.94', x, 556, 121, 0.8)
    fill(kpiColors[index], x, 617, 121, 1.5)
    text(label, x + 10, 596, 6.6, '0.35 0.42 0.53', true)
    text(String(value), x + 10, 570, 19, '0.06 0.09 0.16', true)
  }

  fill('1 1 1', 42, 465, 511, 73)
  fill('0.04 0.36 1.00', 42, 536, 511, 2)
  text('RESUMEN DE TEMPERATURA INTERNA', 57, 524, 7.5, '0.04 0.36 1.00', true)
  const stats: Array<[string, string, number]> = [
    ['MÍNIMA', temp(minimo), 57],
    ['PROMEDIO', temp(promedio), 184],
    ['MÁXIMA', temp(maximo), 311],
    ['RANGO ESPERADO', '2–8 °C', 438],
  ]
  for (const [label, value, x] of stats) {
    text(label, x, 505, 7, '0.35 0.42 0.53', true)
    text(value, x, 482, 15, '0.06 0.09 0.16', true)
  }
  stroke('0.85 0.89 0.94', 170, 477, 170, 508, 0.6)
  stroke('0.85 0.89 0.94', 297, 477, 297, 508, 0.6)
  stroke('0.85 0.89 0.94', 424, 477, 424, 508, 0.6)

  text('Lecturas recientes', 42, 446, 12, '0.06 0.09 0.16', true)
  text(`Mostrando ${Math.min(5, lecturas.length)} de ${lecturas.length}`, 457, 446, 8, '0.35 0.42 0.53')
  fill('0.91 0.94 0.97', 42, 420, 511, 19)
  text('FECHA Y HORA', 51, 427, 7, '0.28 0.36 0.48', true)
  text('EQUIPO', 205, 427, 7, '0.28 0.36 0.48', true)
  text('TEMP. INTERNA', 344, 427, 7, '0.28 0.36 0.48', true)
  text('RIESGO', 472, 427, 7, '0.28 0.36 0.48', true)
  const etiquetasRiesgo: Record<string, string> = {
    normal: 'Normal', riesgo_preventivo: 'Preventivo', excursion_critica: 'Crítico',
  }
  const filas = lecturas.slice(0, 5)
  if (!filas.length) {
    text('Sin lecturas registradas en este periodo.', 51, 404, 9, '0.35 0.42 0.53')
  } else {
    filas.forEach((lectura, index) => {
      const y = 393 - index * 20
      if (index % 2 === 0) fill('1 1 1', 42, y - 7, 511, 18)
      text(fecha(lectura.timestamp), 51, y, 8, '0.06 0.09 0.16')
      text(lectura.device_id, 205, y, 8, '0.06 0.09 0.16')
      text(temp(lectura.temperatura_interna), 344, y, 8, '0.06 0.09 0.16', true)
      text(etiquetasRiesgo[lectura.riesgo_efectivo ?? lectura.nivel_riesgo ?? ''] ?? 'Sin clasificar', 472, y, 7.5, '0.28 0.36 0.48')
      stroke('0.85 0.89 0.94', 42, y - 8, 553, y - 8, 0.45)
    })
  }

  const alertY = 238
  fill('1 1 1', 42, alertY, 511, 54)
  fill('1.00 0.48 0.64', 42, alertY, 3, 54)
  text('Alertas del periodo', 57, alertY + 35, 10, '0.06 0.09 0.16', true)
  text(`${alertas.length} alertas registradas`, 57, alertY + 17, 8.5, '0.28 0.36 0.48')
  if (alertas[0]) {
    const severidad = etiquetasRiesgo[alertas[0].nivel_riesgo] ?? 'Alerta'
    text(`Más reciente: ${severidad} · ${fecha(alertas[0].created_at)}`, 294, alertY + 24, 7.5, '0.35 0.20 0.28')
  } else {
    text('Sin alertas registradas en el periodo.', 294, alertY + 24, 8, '0.35 0.42 0.53')
  }

  text('Trazabilidad', 42, 210, 10, '0.06 0.09 0.16', true)
  text(`${trazabilidad.length} registros · ${acciones.length} acciones correctivas relacionadas con alertas del periodo.`, 42, 193, 8, '0.28 0.36 0.48')
  text('Integridad de registros', 42, 163, 9, '0.06 0.09 0.16', true)
  fill('1.00 0.94 0.96', 42, 130, 511, 24)
  fill('1.00 0.48 0.64', 42, 130, 3, 24)
  text('Verificación criptográfica no disponible en modo demostración.', 54, 139, 8, '0.35 0.20 0.28')
  stroke('0.85 0.89 0.94', 42, 91, 553, 91, 0.8)
  text('Documento de demostración generado en navegador · ColdCare', 42, 73, 7, '0.35 0.42 0.53')

  const contenido = ops.join('\n')

  const objetos = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${contenido.length} >>\nstream\n${contenido}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
  ]

  let pdf = '%PDF-1.4\n'
  const offsets: number[] = []
  objetos.forEach((cuerpo, i) => {
    offsets.push(pdf.length)
    pdf += `${i + 1} 0 obj\n${cuerpo}\nendobj\n`
  })
  const inicioXref = pdf.length
  pdf += `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n`
  pdf += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
  pdf += `trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R >>\nstartxref\n${inicioXref}\n%%EOF`

  const bytes = Uint8Array.from(pdf, (char) => char.charCodeAt(0) & 0xff)
  return new Blob([bytes], { type: 'application/pdf' })
}

// B-16: capacidad real del buffer LittleFS del nodo (300 archivos × 100 lecturas).
const CAPACIDAD_BUFFER_NODO = CAPACIDAD_BUFFER_LITTLEFS
const MENSAJE_PENDIENTE_BROKER_DEMO =
  'Pendiente en el broker: cree o actualice el usuario con este token en la consola de EMQX y confirme la operación en el sistema.'

function tokenDemo(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function esperar(ms: number): Promise<void> {
  return new Promise((resolver) => setTimeout(resolver, ms))
}

function responder<T>(config: InternalAxiosRequestConfig, data: T, status = 200, headers: Record<string, string> = {}): AxiosResponse<T> {
  return { data, status, statusText: 'OK', headers, config }
}

function fallar(config: InternalAxiosRequestConfig, status: number, mensaje: string, extra: Record<string, unknown> = {}): never {
  const respuesta = responder(config, { detail: mensaje, ...extra }, status)
  throw new AxiosError(mensaje, 'ERR_BAD_REQUEST', config, null, respuesta)
}

/**
 * Publica en el stream demo lo que el backend emitiría por SSE. Tras la
 * respuesta (microtarea siguiente), como en el backend: primero se confirma
 * la escritura y luego llega el evento.
 */
function emitirSseDemo(detalle: { lectura?: LecturaTermica; alerta?: AlertaTermica }): void {
  if (typeof window === 'undefined') return
  setTimeout(() => window.dispatchEvent(new CustomEvent(EVENTO_SSE_DEMO, { detail: detalle })), 0)
}

function parametros(config: InternalAxiosRequestConfig): Record<string, string> {
  const crudos = (config.params ?? {}) as Record<string, unknown>
  const params: Record<string, string> = {}
  if (config.url && config.url.includes('?')) {
    const search = config.url.split('?')[1]
    const parsed = new URLSearchParams(search)
    parsed.forEach((v, k) => {
      params[k] = v
    })
  }
  Object.entries(crudos)
    .filter(([, v]) => v !== undefined && v !== null)
    .forEach(([k, v]) => {
      params[k] = String(v)
    })
  return params
}

function cuerpoJson(config: InternalAxiosRequestConfig): Record<string, unknown> {
  if (typeof config.data === 'string') {
    try {
      return JSON.parse(config.data) as Record<string, unknown>
    } catch {
      return {}
    }
  }
  return (config.data ?? {}) as Record<string, unknown>
}

/**
 * Igual que el backend: `device_id` exacto, fechas como instantes, orden
 * descendente, `limite` + `offset` y el total sin paginar (`X-Total-Count`,
 * HU-31/HU-36) para que la tabla del Historial pagine todo el periodo.
 */
function lecturasFiltradas(params: Record<string, string>): { pagina: LecturaTermica[]; total: number } {
  let resultado = [...estadoDemo.lecturas].reverse() // más recientes primero
  if (params.device_id) resultado = resultado.filter((l) => l.device_id === params.device_id)
  if (params.nivel_riesgo) resultado = resultado.filter((l) => l.nivel_riesgo === params.nivel_riesgo)
  // HU-36 / B-14: el historial filtra por riesgo efectivo, como el backend.
  if (params.riesgo_efectivo) resultado = resultado.filter((l) => l.riesgo_efectivo === params.riesgo_efectivo)
  if (params.estado_conectividad) resultado = resultado.filter((l) => l.estado_conectividad === params.estado_conectividad)
  const desde = params.desde ? Date.parse(params.desde) : Number.NEGATIVE_INFINITY
  const hasta = params.hasta ? Date.parse(params.hasta) : Number.POSITIVE_INFINITY
  if (params.desde || params.hasta) {
    resultado = resultado.filter((l) => {
      const t = Date.parse(l.timestamp)
      return t >= desde && t <= hasta
    })
  }
  const offset = Math.max(0, Number(params.offset ?? 0) || 0)
  const pagina = resultado.slice(offset, offset + Number(params.limite ?? 100)).map(completarLecturaDemo)
  return { pagina, total: resultado.length }
}

/** Brecha de buffer agotado con los campos del backend actual (HU-48). */
function brechaBufferDemo(desde: string | null, hasta: string | null, perdidas: number, abierta: boolean, ahora: string) {
  return {
    desde,
    hasta,
    muestras_perdidas: perdidas,
    perdidas,
    causa: 'buffer_agotado' as const,
    causa_nodo: 'buffer_lleno',
    descripcion:
      'El almacenamiento local (LittleFS) del nodo se llenó durante una desconexión prolongada y las muestras de este tramo no se pudieron guardar.',
    abierta,
    registrada_en: ahora,
    actualizada_en: ahora,
    cerrada_en: abierta ? null : ahora,
  }
}

/** Buffer del estado operativo con los campos del backend actual (HU-48). */
function bufferRespuestaDemo(buffer: BufferLittleFS | undefined): BufferLittleFS | undefined {
  if (!buffer) return undefined
  return {
    ...buffer,
    ocupacion_pct: buffer.limite > 0 ? Math.min(100, Math.round((buffer.pendientes / buffer.limite) * 100)) : null,
    rango_estimado: buffer.rango_estimado ?? false,
    cuarentena: buffer.cuarentena ?? 0,
    // Como el backend: de la más reciente a la más antigua.
    brechas: brechasRecientes(buffer),
  }
}

function alertasFiltradas(params: Record<string, string>): AlertaTermica[] {
  // D7: como el backend, el nombre de quien la reconoció ya resuelto. Siempre
  // copias, como una respuesta serializada: si la interfaz guardara el objeto
  // del estado demo, una escritura posterior (reconocer, atender) lo cambiaría
  // por debajo y la actualización local partiría de un estado que aún no le llegó.
  let resultado = [...estadoDemo.alertas]
    .reverse()
    .map((a) => (a.revisada_por ? { ...a, revisada_por_nombre: usuarioDemo(a.revisada_por)?.nombre ?? null } : { ...a }))
  // HU-23: `estado` es el filtro real; `revisada` se conserva solo por si
  // algún consumidor viejo del demo todavía lo manda.
  if (params.estado) resultado = resultado.filter((a) => a.estado === params.estado)
  if (params.revisada === 'true') resultado = resultado.filter((a) => a.revisada)
  if (params.revisada === 'false') resultado = resultado.filter((a) => !a.revisada)
  return resultado.slice(0, Number(params.limite ?? 200))
}

function usuarioDemo(id: string): Usuario | undefined {
  return estadoDemo.usuarios.find((usuario) => usuario.id === id)
}

function dispositivoDemo(id: string): Dispositivo | undefined {
  return estadoDemo.dispositivos.find((dispositivo) => dispositivo.id === id) as
    | Dispositivo
    | undefined
}

/** Watchdog local del fake API. Evalúa silencio por última lectura, no por LWT. */
function revisarSilencioDemo(dispositivo: Dispositivo, ahora = Date.now()): void {
  if (!dispositivo.activo) return
  const ultimoReporte = dispositivo.ultimo_reporte_en ?? dispositivo.ultimo_evento?.received_at ?? null
  const referencia = ultimoReporte ?? dispositivo.registrado_en ?? null
  const timestamp = referencia ? Date.parse(referencia) : Number.NaN
  if (!Number.isFinite(timestamp)) return

  const umbral = umbralSilencioSegundos(dispositivo)
  const sinDatos = ahora - timestamp >= umbral * 1000
  const incidentes = estadoDemo.incidentesOperativos.filter((incidente) => incidente.device_id === dispositivo.id)
  const activo = incidentes.find((incidente) => incidente.estado === 'activo')

  if (sinDatos) {
    dispositivo.estado_operativo = 'SIN_DATOS'
    if (!activo) {
      const incidente: IncidenteOperativo = {
        id: `op-${dispositivo.id}-${timestamp}`,
        device_id: dispositivo.id,
        tipo: 'sin_datos',
        estado: 'activo',
        detectado_en: new Date(timestamp + umbral * 1000).toISOString(),
        ultimo_reporte_en: ultimoReporte ? new Date(Date.parse(ultimoReporte)).toISOString() : null,
        umbral_silencio_segundos: umbral,
        recuperado_en: null,
      }
      estadoDemo.incidentesOperativos.push(incidente)
    }
    return
  }

  if (activo) {
    activo.estado = 'resuelto'
    activo.recuperado_en = new Date(ahora).toISOString()
  }
  if (dispositivo.estado_operativo === 'SIN_DATOS' || activo) {
    const ds18b20 = dispositivo.sensores?.find((sensor) => sensor.modelo === 'DS18B20')
    dispositivo.estado_operativo = ds18b20?.estado === 'error' ? 'FALLA_SENSOR' : 'OPERATIVO'
  }
}

function sesionDemo(config: InternalAxiosRequestConfig): { sub?: unknown; email?: unknown } | null {
  const authorization = config.headers.get('Authorization')
  if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) return null

  try {
    const payload = authorization.slice('Bearer '.length).split('.')[1]
    if (!payload) return null
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/')
    const relleno = '='.repeat((4 - (base64.length % 4)) % 4)
    return JSON.parse(atob(base64 + relleno)) as { sub?: unknown; email?: unknown }
  } catch {
    return null
  }
}

function actorDemo(config: InternalAxiosRequestConfig): string | null {
  const actor = sesionDemo(config)?.sub
  return typeof actor === 'string' ? actor : null
}

/**
 * `require_roles` del backend en la demo: el administrador pasa siempre; otro
 * rol fuera de `roles` recibe 403 y queda RBAC_DENEGADO en la bitácora.
 */
function exigirRolDemo(config: InternalAxiosRequestConfig, roles: Rol[], recurso: string): Usuario {
  const actor = actorDemo(config)
  const usuario = actor ? usuarioDemo(actor) : undefined
  if (!usuario || !usuario.is_active) fallar(config, 401, 'Sesión no válida')
  if (usuario.rol !== 'administrador' && !roles.includes(usuario.rol)) {
    registrarAuditoriaDemo('RBAC_DENEGADO', recurso, usuario.id, 'denegado', { rol: usuario.rol })
    fallar(config, 403, 'No tiene permisos para esta operación')
  }
  return usuario
}

function registrarCambioDispositivo(
  deviceId: string,
  campo: string,
  anterior: unknown,
  nuevo: unknown,
  config: InternalAxiosRequestConfig,
): void {
  // Vaciar un campo que ya estaba vacío (`null` frente a `undefined`) no es un cambio.
  if (Object.is(anterior ?? null, nuevo ?? null)) return
  const historial = historialConfiguracionDemo.get(deviceId) ?? []
  historial.unshift({
    id: `cfg-demo-${siguienteCambioDemo++}`,
    device_id: deviceId,
    campo,
    valor_anterior: anterior == null ? null : String(anterior),
    valor_nuevo: nuevo == null ? null : String(nuevo),
    actor_id: actorDemo(config),
    created_at: new Date().toISOString(),
  })
  historialConfiguracionDemo.set(deviceId, historial)
}

function cambiarCampoDispositivo(
  dispositivo: Dispositivo,
  deviceId: string,
  campo: keyof Dispositivo,
  valor: unknown,
  config: InternalAxiosRequestConfig,
): void {
  const anterior = dispositivo[campo]
  registrarCambioDispositivo(deviceId, campo, anterior, valor, config)
  Object.assign(dispositivo, { [campo]: valor })
}

/** Igual que el backend: acción exacta, usuario, periodo y resultado (HU-42/HU-50). */
function auditoriaFiltrada(params: Record<string, string>) {
  let registros = [...estadoDemo.auditoria].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
  if (params.accion) registros = registros.filter((registro) => registro.accion === String(params.accion))
  if (params.usuario_id) registros = registros.filter((registro) => registro.usuario_id === String(params.usuario_id))
  if (params.resultado) registros = registros.filter((registro) => (registro.resultado ?? 'exitoso') === params.resultado)
  const desde = params.desde ? Date.parse(String(params.desde)) : Number.NEGATIVE_INFINITY
  const hasta = params.hasta ? Date.parse(String(params.hasta)) : Number.POSITIVE_INFINITY
  if (Number.isFinite(desde)) registros = registros.filter((registro) => Date.parse(registro.created_at) >= desde)
  if (Number.isFinite(hasta)) registros = registros.filter((registro) => Date.parse(registro.created_at) <= hasta)
  return registros
}

export const demoAdapter: AxiosAdapter = async (config) => {
  await esperar(180 + Math.random() * 240)

  const metodo = (config.method ?? 'get').toLowerCase()
  const url = (config.url ?? '').split('?')[0]
  const params = parametros(config)

  /* ── Autenticación ─────────────────────────────────────────── */
  if (metodo === 'post' && url === '/api/auth/login') {
    const cuerpo = new URLSearchParams(String(config.data ?? ''))
    const email = cuerpo.get('username') ?? 'farmaceutico@demo.pe'
    const emailNormalizado = email.trim().toLowerCase()
    const password = cuerpo.get('password') ?? ''
    const usuario = estadoDemo.usuarios.find((item) => item.email.toLowerCase() === emailNormalizado)
    const ahora = Date.now()
    const control = intentosLoginDemo.get(emailNormalizado) ?? { cantidad: 0, inicio: ahora, bloqueadoHasta: 0 }
    if (ahora >= control.inicio + 5 * 60_000 && ahora >= control.bloqueadoHasta) {
      control.cantidad = 0
      control.inicio = ahora
      intentosLoginDemo.set(emailNormalizado, control)
    }
    if (control.bloqueadoHasta > ahora) {
      registrarAuditoriaDemo('UMBRAL_INTENTOS_FALLIDOS_EXCEDIDO', 'auth/login', usuario?.id ?? null, 'bloqueado')
      fallar(config, 429, 'Demasiados intentos fallidos')
    }
    const passwordValida = password === passwordDemoVigente(emailNormalizado)
    if (!usuario || !usuario.is_active || !passwordValida) {
      control.cantidad += 1
      if (control.cantidad >= 5) control.bloqueadoHasta = ahora + 5 * 60_000
      intentosLoginDemo.set(emailNormalizado, control)
      registrarAuditoriaDemo('LOGIN_FALLIDO', '/api/auth/login', usuario?.id ?? null, 'fallido')
      if (control.bloqueadoHasta > ahora) {
        registrarAuditoriaDemo('UMBRAL_INTENTOS_FALLIDOS_EXCEDIDO', 'auth/login', usuario?.id ?? null, 'bloqueado')
        fallar(config, 429, 'Demasiados intentos fallidos')
      }
      fallar(config, 401, 'Correo o contraseña incorrectos')
    }
    intentosLoginDemo.delete(emailNormalizado)
    if (config.headers.get('X-Demo-Acceso-Rapido') !== '1') {
      const desafio = `demo-${tokenDemo()}`
      desafiosDemo.set(desafio, {
        email: emailNormalizado,
        expiraEn: ahora + VIGENCIA_CODIGO_DEMO_S * 1000,
        reenviarDesde: ahora + ESPERA_REENVIO_DEMO_S * 1000,
        intentos: 0,
      })
      registrarAuditoriaDemo('LOGIN_CODIGO_EMITIDO', '/api/auth/login', usuario.id, 'exitoso')
      return responder(config, respuestaDesafioDemo(desafio, emailNormalizado, ahora))
    }
    registrarAuditoriaDemo('LOGIN_EXITOSO', '/api/auth/login', usuario.id, 'exitoso')
    return responder(config, respuestaSesionDemo(usuario))
  }
  if (metodo === 'post' && url === '/api/auth/login/verificar') {
    const cuerpo = cuerpoJson(config)
    const desafio = String(cuerpo.desafio ?? '')
    const codigo = String(cuerpo.codigo ?? '').replace(/\D/g, '')
    const registro = desafiosDemo.get(desafio)
    const ahora = Date.now()
    if (!registro || registro.expiraEn <= ahora) {
      desafiosDemo.delete(desafio)
      fallar(config, 401, 'La verificación caducó o no es válida. Vuelve a iniciar sesión.')
    }
    const usuario = estadoDemo.usuarios.find((item) => item.email.toLowerCase() === registro.email)
    if (codigo !== CODIGO_VERIFICACION_DEMO) {
      registro.intentos += 1
      registrarAuditoriaDemo('LOGIN_CODIGO_FALLIDO', '/api/auth/login/verificar', usuario?.id ?? null, 'fallido')
      if (registro.intentos >= MAX_INTENTOS_CODIGO_DEMO) {
        desafiosDemo.delete(desafio)
        fallar(config, 401, 'Se agotaron los intentos para este código. Vuelve a iniciar sesión.')
      }
      fallar(config, 401, 'El código no es correcto.')
    }
    desafiosDemo.delete(desafio)
    if (!usuario || !usuario.is_active) fallar(config, 401, 'La verificación caducó o no es válida. Vuelve a iniciar sesión.')
    registrarAuditoriaDemo('LOGIN_EXITOSO', '/api/auth/login', usuario.id, 'exitoso', { metodo: 'password+codigo' })
    return responder(config, respuestaSesionDemo(usuario))
  }
  if (metodo === 'post' && url === '/api/auth/login/reenviar') {
    const desafio = String(cuerpoJson(config).desafio ?? '')
    const registro = desafiosDemo.get(desafio)
    const ahora = Date.now()
    if (!registro || registro.expiraEn <= ahora) {
      fallar(config, 401, 'La verificación caducó o no es válida. Vuelve a iniciar sesión.')
    }
    if (ahora < registro.reenviarDesde) {
      const segundos = Math.ceil((registro.reenviarDesde - ahora) / 1000)
      const respuesta = responder(config, { detail: `Espera ${segundos} segundos antes de pedir otro código.` }, 429)
      respuesta.headers = { 'retry-after': String(segundos) }
      throw new AxiosError(respuesta.data.detail, 'ERR_BAD_REQUEST', config, null, respuesta)
    }
    registro.expiraEn = ahora + VIGENCIA_CODIGO_DEMO_S * 1000
    registro.reenviarDesde = ahora + ESPERA_REENVIO_DEMO_S * 1000
    return responder(config, respuestaDesafioDemo(desafio, registro.email, ahora))
  }
  if (metodo === 'post' && url === '/api/auth/sse-ticket') {
    return responder(config, { ticket: 'ticket-demo' })
  }
  // FE-005: consentimiento (HU-44). La demo lo registra sin persistirlo.
  if (metodo === 'post' && url === '/api/auth/privacidad/aceptar') {
    return responder(config, { privacy_accepted: true, privacy_version_accepted: '1.0' })
  }
  if (metodo === 'post' && url === '/api/auth/privacidad/rechazar') {
    fallar(config, 401, 'Consentimiento rechazado: sesión cerrada')
  }
  // Recuperación y activación por código: mismo contrato que el backend. La
  // demo no envía correos; el código es CODIGO_VERIFICACION_DEMO.
  if (metodo === 'post' && url === '/api/auth/recuperar-password') {
    registrarAuditoriaDemo('RECUPERACION_PASSWORD_SOLICITADA', '/api/auth/recuperar-password', null, 'exitoso')
    return responder(
      config,
      { detail: 'Si el correo corresponde a una cuenta activa, recibirás un código de verificación para restablecer la contraseña.' },
      202,
    )
  }
  if (metodo === 'post' && url === '/api/auth/restablecer-password') {
    const cuerpo = cuerpoJson(config)
    const passwordNueva = String(cuerpo.password_nueva ?? cuerpo.nueva_password ?? '')
    if (passwordNueva.length < 10 || !/\p{L}/u.test(passwordNueva) || !/\d/.test(passwordNueva)) {
      fallar(config, 422, 'La contraseña debe combinar letras y números')
    }
    if (cuerpo.token !== undefined) fallar(config, 400, 'El enlace de recuperación no es válido o ya caducó.')
    const email = String(cuerpo.email ?? '').trim().toLowerCase()
    const codigo = String(cuerpo.codigo ?? '').replace(/\D/g, '')
    const usuario = estadoDemo.usuarios.find((item) => item.email.toLowerCase() === email)
    // Las cuentas demo (y las creadas en la sesión) aceptan el código demo
    // como código de activación o de recuperación.
    if (!usuario || !usuario.is_active || codigo !== CODIGO_VERIFICACION_DEMO) {
      registrarAuditoriaDemo('RESTABLECER_CODIGO_FALLIDO', '/api/auth/restablecer-password', usuario?.id ?? null, 'fallido')
      fallar(config, 400, 'El código no es válido o ya caducó. Solicita uno nuevo.')
    }
    passwordsDemo.set(email, passwordNueva)
    usuario.debe_cambiar_password = false
    registrarAuditoriaDemo('PASSWORD_RESTABLECIDA', '/api/auth/restablecer-password', usuario.id, 'exitoso', { metodo: 'codigo' })
    return responder(config, null, 204)
  }
  if (metodo === 'post' && url === '/api/auth/cambiar-password') {
    const actor = actorDemo(config)
    const usuario = actor ? usuarioDemo(actor) : undefined
    if (!usuario?.is_active) fallar(config, 401, 'Sesión no válida')
    const cuerpo = cuerpoJson(config)
    const nueva = String(cuerpo.password_nueva ?? '')
    if (problemaPassword(nueva)) fallar(config, 422, 'La contraseña nueva no cumple los requisitos')
    if (cuerpo.password_actual !== passwordDemoVigente(usuario.email)) fallar(config, 400, 'La contraseña actual no es correcta')
    if (cuerpo.password_actual === nueva) fallar(config, 400, 'La nueva contraseña debe ser distinta de la actual')
    passwordsDemo.set(usuario.email, nueva)
    usuario.debe_cambiar_password = false
    registrarAuditoriaDemo('PASSWORD_CAMBIADA', 'auth/cambiar-password', usuario.id, 'exitoso')
    return responder(config, respuestaSesionDemo(usuario))
  }

  /* ── Lecturas y alertas ─────────────────────────────────────── */
  if (metodo === 'get' && url === '/api/lecturas') {
    if (params.desde && params.hasta && Date.parse(params.desde) > Date.parse(params.hasta)) {
      fallar(config, 422, 'desde no puede ser posterior a hasta')
    }
    const { pagina, total } = lecturasFiltradas(params)
    return responder(config, pagina, 200, { 'x-total-count': String(total) })
  }
  // HU-31 / HU-36: serie agregada del periodo completo (mismas validaciones que el backend).
  if (metodo === 'get' && url === '/api/lecturas/serie') {
    const resultado = calcularSerieDemo(params, params.device_id ? dispositivoDemo(params.device_id) : undefined, estadoDemo.lecturas)
    if (!resultado.ok) fallar(config, resultado.status, resultado.detalle)
    return responder(config, resultado.serie)
  }
  if (metodo === 'get' && url === '/api/alertas') {
    return responder(config, alertasFiltradas(params))
  }

  // HU-23 Escenario 1: PENDIENTE -> RECONOCIDA. Reconocer dos veces es un
  // 409, igual que en el backend (`AlertaTermica.reconocer()`).
  const revisar = /^\/api\/alertas\/([^/]+)\/revisar$/.exec(url)
  if (metodo === 'patch' && revisar) {
    const actor = exigirRolDemo(config, ['farmaceutico'], `alertas/${revisar[1]}`)
    const alerta = estadoDemo.alertas.find((a) => a.id === revisar[1])
    if (!alerta) fallar(config, 404, 'Alerta no encontrada')
    if (alerta.estado !== 'pendiente') {
      fallar(config, 409, `La alerta ya fue reconocida (estado actual: ${alerta.estado})`)
    }
    alerta.estado = 'reconocida'
    alerta.reconocida_en = new Date().toISOString()
    alerta.revisada = true
    alerta.revisada_por = actor.id
    registrarAuditoriaDemo('REVISAR_ALERTA', `alertas/${alerta.id}`, actor.id, 'exitoso', { nivel_riesgo: alerta.nivel_riesgo })
    return responder(config, { ...alerta, revisada_por_nombre: actor.nombre })
  }

  // HU-27 + HU-23 (como el backend desde fix/backlog-r2-alertas): solo el
  // farmacéutico (y el administrador) registra la acción; el técnico recibe
  // 403 (H16). Sobre una PENDIENTE, quien registra la reconoce primero
  // (REVISAR_ALERTA con origen `accion_correctiva`, mismo instante) y luego
  // queda ATENDIDA. Ya atendida es 409.
  const accion = /^\/api\/alertas\/([^/]+)\/acciones-correctivas$/.exec(url)
  if (metodo === 'post' && accion) {
    const actor = exigirRolDemo(config, ['farmaceutico'], `alertas/${accion[1]}/acciones-correctivas`)
    const alerta = estadoDemo.alertas.find((a) => a.id === accion[1])
    if (!alerta) fallar(config, 404, 'Alerta no encontrada')
    if (alerta.estado === 'atendida') {
      fallar(config, 409, 'La alerta ya fue atendida por otra acción correctiva')
    }
    const ahora = new Date().toISOString()
    if (alerta.estado === 'pendiente') {
      alerta.estado = 'reconocida'
      alerta.reconocida_en = ahora
      alerta.revisada = true
      alerta.revisada_por = actor.id
      registrarAuditoriaDemo('REVISAR_ALERTA', `alertas/${alerta.id}`, actor.id, 'exitoso', {
        nivel_riesgo: alerta.nivel_riesgo,
        origen: 'accion_correctiva',
      })
    }
    alerta.estado = 'atendida'
    alerta.atendida_en = ahora

    const nueva = {
      id: `ac-vivo-${Date.now()}`,
      alert_id: accion[1],
      usuario_id: actor.id,
      decision: String(cuerpoJson(config).decision ?? ''),
      descripcion: String(cuerpoJson(config).descripcion ?? ''),
      justificacion: String(cuerpoJson(config).justificacion ?? ''),
      created_at: ahora,
      corrige_accion_id: null,
    }
    estadoDemo.acciones.push(nueva)
    return responder(config, nueva, 201)
  }

  // HU-23 criterio 4: cronología de atención de una alerta, de solo lectura.
  const listarAcciones = /^\/api\/alertas\/([^/]+)\/acciones-correctivas$/.exec(url)
  if (metodo === 'get' && listarAcciones) {
    const alerta = estadoDemo.alertas.find((a) => a.id === listarAcciones[1])
    if (!alerta) fallar(config, 404, 'Alerta no encontrada')
    const propias = estadoDemo.acciones
      .filter((a) => a.alert_id === listarAcciones[1])
      .sort((a, b) => new Date(a.created_at ?? 0).getTime() - new Date(b.created_at ?? 0).getTime())
    // HU-28 / D7: mismo contrato que el backend (vigencia y nombres resueltos).
    const rectificadaPor = new Map(propias.filter((a) => a.corrige_accion_id).map((a) => [a.corrige_accion_id, a.id]))
    return responder(
      config,
      propias.map((a) => ({
        ...a,
        usuario_nombre: estadoDemo.usuarios.find((u) => u.id === a.usuario_id)?.nombre ?? null,
        rectificada_por_id: rectificadaPor.get(a.id) ?? null,
        vigente: !rectificadaPor.has(a.id),
      })),
    )
  }

  // HU-28: corrige una justificación creando un nuevo evento que referencia
  // a la anterior, sin sobrescribirla.
  const rectificar = /^\/api\/alertas\/acciones-correctivas\/([^/]+)\/rectificar$/.exec(url)
  if (metodo === 'post' && rectificar) {
    const anterior = estadoDemo.acciones.find((a) => a.id === rectificar[1])
    if (!anterior) fallar(config, 404, 'Acción correctiva no encontrada')
    if (estadoDemo.acciones.some((a) => a.corrige_accion_id === anterior.id)) {
      fallar(config, 409, 'La acción ya fue rectificada: solo se puede rectificar la versión vigente.')
    }
    const cuerpo = cuerpoJson(config)
    // HU-28 esc. 2: decisión, acción y justificación; lo no enviado se hereda.
    const nuevo = (campo: 'decision' | 'descripcion' | 'justificacion') =>
      typeof cuerpo[campo] === 'string' && (cuerpo[campo] as string).trim() ? (cuerpo[campo] as string).trim() : (anterior[campo] ?? null)
    const motivo = String(cuerpo.motivo_rectificacion ?? '').trim()
    if (motivo.length < 10) fallar(config, 422, 'El motivo de la rectificación necesita al menos 10 caracteres')
    const sinCambios = (['decision', 'descripcion', 'justificacion'] as const).every((campo) => nuevo(campo) === (anterior[campo] ?? null))
    if (sinCambios) fallar(config, 422, 'La rectificación debe cambiar la decisión, la acción o la justificación')
    const rectificacion = {
      id: `ac-vivo-${Date.now()}`,
      alert_id: anterior.alert_id,
      usuario_id: 'u-01',
      decision: nuevo('decision'),
      descripcion: nuevo('descripcion') ?? '',
      justificacion: nuevo('justificacion'),
      created_at: new Date().toISOString(),
      corrige_accion_id: anterior.id,
      motivo_rectificacion: motivo,
    }
    estadoDemo.acciones.push(rectificacion)
    return responder(config, rectificacion, 201)
  }

  /* ── Trazabilidad ───────────────────────────────────────────── */
  // HU-26: una cadena por equipo y la de SISTEMA (registros sin equipo).
  if (metodo === 'get' && url === '/api/trazabilidad/cadenas') {
    const cadenas = new Map<string, { total: number; ultimo: string | null }>()
    for (const registro of estadoDemo.trazabilidad) {
      const chainId = registro.device_id ?? 'SISTEMA'
      const actual = cadenas.get(chainId) ?? { total: 0, ultimo: null }
      actual.total += 1
      if (!actual.ultimo || registro.timestamp > actual.ultimo) actual.ultimo = registro.timestamp
      cadenas.set(chainId, actual)
    }
    return responder(
      config,
      [...cadenas.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([chain_id, c]) => ({ chain_id, es_sistema: chain_id === 'SISTEMA', total_registros: c.total, ultimo_registro_en: c.ultimo })),
    )
  }
  if (metodo === 'get' && url === '/api/trazabilidad/verificar') {
    // HU-26 esc. 1: con `chain_id`, solo esa cadena; sin registros, 404 (nada que dar por íntegro).
    const chainId = params.chain_id ? String(params.chain_id) : null
    const deLaCadena = estadoDemo.trazabilidad.filter((registro) => !chainId || (registro.device_id ?? 'SISTEMA') === chainId)
    if (chainId && deLaCadena.length === 0) fallar(config, 404, 'La cadena no tiene registros')
    const inconsistente = deLaCadena.find((registro) => !registrosAisladosDemo.has(registro.id) && registrosCorrompidosDemo.has(registro.id))
    const indice = inconsistente ? deLaCadena.indexOf(inconsistente) : -1
    return responder(config, {
      integra: !inconsistente,
      estado: inconsistente ? 'ruptura_detectada' : 'integra',
      chain_id: chainId,
      total_registros: deLaCadena.filter((registro) => !registrosAisladosDemo.has(registro.id)).length,
      primer_registro_inconsistente: inconsistente ? indice : null,
      detalle_inconsistencia: inconsistente ? {
        id: inconsistente.id,
        tipo_evento: inconsistente.tipo_evento,
        timestamp: inconsistente.timestamp,
        hash_esperado: `${inconsistente.hash_actual.slice(0, -1)}0`,
        hash_almacenado: inconsistente.hash_actual,
        mensaje: 'Inconsistencia simulada en datos de demostración',
        chain_id: inconsistente.device_id ?? 'SISTEMA',
        tipo_discrepancia: 'payload_alterado',
      } : null,
      registros_posteriores_afectados: inconsistente ? deLaCadena.length - indice - 1 : 0,
      total_rupturas: inconsistente ? 1 : 0,
      total_no_verificables: 0,
      versiones_hash: [],
    })
  }
  if (metodo === 'get' && url === '/api/trazabilidad/verificar-dispositivo') {
    const deviceId = String(params.device_id ?? '')
    const desde = String(params.desde ?? '')
    const hasta = String(params.hasta ?? '')
    const inicio = Date.parse(desde)
    const fin = Date.parse(hasta)
    if (!deviceId || !Number.isFinite(inicio) || !Number.isFinite(fin) || inicio > fin) {
      fallar(config, 422, 'El dispositivo y un periodo válido son obligatorios')
    }
    const registros = estadoDemo.trazabilidad.filter((registro) => {
      const timestamp = Date.parse(registro.timestamp)
      return (
        registro.device_id === deviceId &&
        timestamp >= inicio &&
        timestamp <= fin &&
        !registrosAisladosDemo.has(registro.id)
      )
    })
    // HU-37 esc. 2: la lectura alterada se señala con su ID y la verificación sigue.
    const corrupto = (id: string) => registrosCorrompidosDemo.has(id)
    const corruptos = registros.filter((registro) => corrupto(registro.id))
    return responder(config, {
      device_id: deviceId,
      desde,
      hasta,
      integra: corruptos.length === 0,
      estado: corruptos.length === 0 ? 'integra' : 'corrupta',
      total_bloques_verificados: registros.length,
      total_corruptos: corruptos.length,
      total_no_verificables: 0,
      registros_del_dispositivo: registros.map(({ id, tipo_evento, timestamp }) => ({
        id,
        tipo_evento,
        timestamp,
        integro: !corrupto(id),
        estado: corrupto(id) ? 'corrupto' : 'integro',
        tipo_discrepancia: corrupto(id) ? 'payload_alterado' : null,
        chain_seq: estadoDemo.trazabilidad.indexOf(estadoDemo.trazabilidad.find((r) => r.id === id)!) + 1,
      })),
      primer_registro_inconsistente: corruptos[0]?.id ?? null,
      versiones_hash: [],
    })
  }
  if (metodo === 'post' && url === '/api/demo/trazabilidad/simular-inconsistencia') {
    const registro = estadoDemo.trazabilidad[0]
    if (!registro) fallar(config, 404, 'No hay registros de demostración')
    registrosCorrompidosDemo.add(registro.id)
    cadenaComprometidaDemo = true
    return responder(config, { simulado: true, registro_id: registro.id })
  }
  if (metodo === 'get' && url === '/api/trazabilidad') {
    let registros = [...estadoDemo.trazabilidad].reverse()
    if (params.tipo_evento) registros = registros.filter((r) => r.tipo_evento === params.tipo_evento)
    if (params.device_id) registros = registros.filter((r) => r.device_id === params.device_id)
    return responder(config, registros.slice(0, Number(params.limite ?? 200)))
  }
  const aislar = /^\/api\/trazabilidad\/corrupcion\/([^/]+)\/aislar$/.exec(url)
  if (metodo === 'post' && aislar) {
    const registro = estadoDemo.trazabilidad.find((r) => r.id === aislar[1])
    if (!registro) fallar(config, 404, 'Registro de trazabilidad no encontrado')
    registrosAisladosDemo.add(registro.id)
    registrosCorrompidosDemo.delete(registro.id)
    cadenaComprometidaDemo = false
    return responder(config, { registro_id: registro.id, aislado: true })
  }

  /* ── Reportes BPA ───────────────────────────────────────────── */
  if (metodo === 'get' && url === '/api/reportes/bpa') {
    const desde = params.fecha_desde ?? new Date(0).toISOString()
    const hasta = params.fecha_hasta ?? new Date().toISOString()
    const enRango = (ts: string | null) => ts !== null && ts >= desde && ts <= hasta
    // Igual que el backend: filtra por equipo y corta cada colección en el
    // límite, declarándolo en las banderas de truncado.
    const equipo = params.device_id
    const delEquipo = (id: string | null | undefined) => !equipo || id === equipo
    const LIMITE = 10000
    const lecturas = estadoDemo.lecturas.filter((l) => enRango(l.timestamp) && delEquipo(l.device_id))
    const alertas = estadoDemo.alertas.filter((a) => enRango(a.created_at) && delEquipo(a.device_id))
    const registros = estadoDemo.trazabilidad.filter(
      (r) => enRango(r.timestamp) && delEquipo((r as { device_id?: string | null }).device_id),
    )
    return responder(config, {
      device_id: equipo ?? null,
      fecha_desde: desde,
      fecha_hasta: hasta,
      lecturas: lecturas.slice(0, LIMITE),
      alertas: alertas.slice(0, LIMITE),
      registros_trazabilidad: registros.slice(0, LIMITE),
      truncado: lecturas.length > LIMITE || alertas.length > LIMITE || registros.length > LIMITE,
      lecturas_truncadas: lecturas.length > LIMITE,
      alertas_truncadas: alertas.length > LIMITE,
      trazabilidad_truncada: registros.length > LIMITE,
      limite_por_coleccion: LIMITE,
      // HU-38: resumen del periodo completo, como el backend.
      resumen: resumenReporteDemo(lecturas, alertas, registros.length, desde, hasta),
      resumen_completo: true,
    })
  }

  /* ── Reporte BPA en CSV completo (HU-38) ─────────────────────── */
  if (metodo === 'get' && url === '/api/reportes/bpa/csv') {
    const desde = params.fecha_desde ?? new Date(0).toISOString()
    const hasta = params.fecha_hasta ?? new Date().toISOString()
    const lecturas = estadoDemo.lecturas.filter(
      (l) => l.timestamp >= desde && l.timestamp <= hasta && (!params.device_id || l.device_id === params.device_id),
    )
    return responder(config, new Blob([csvReporteDemo(lecturas, params.idioma ?? 'es')], { type: 'text/csv' }) as unknown, 200)
  }

  /* ── Reporte BPA en PDF (HU-38) ─────────────────────────────
     Faltaba: el botón de PDF no descargaba nada en la demo. Aquí se compone
     un PDF mínimo pero VÁLIDO en el navegador. En el backend real lo genera
     ReportLab con el veredicto de integridad calculado sobre la cadena; esto
     es una muestra de la demostración y lo dice en el propio documento. */
  if (metodo === 'get' && url === '/api/reportes/bpa/pdf') {
    return responder(config, pdfDemostracion(params) as unknown, 200)
  }

  /* ── Estado de la cadena (HU-47) ────────────────────────────── */
  if (metodo === 'get' && url === '/api/trazabilidad/estado') {
    return responder(config, { cadena_comprometida: cadenaComprometidaDemo })
  }

  /* ── Métricas del modelo (RNF-04) ───────────────────────────── */
  if (metodo === 'get' && url === '/api/ia/modelo') {
    // HU-16: los 503 llevan `motivo` y `rechazado_por_verificacion`, como el backend.
    const noDisponible = modeloNoDisponibleDemo()
    if (noDisponible) {
      throw new AxiosError(noDisponible.detail, 'ERR_BAD_RESPONSE', config, null, responder(config, noDisponible, 503))
    }
    return responder(config, METRICAS_IA_DEMO)
  }
  /* ── Clasificación preventiva (HU-20 / HU-34 / HU-46) ──────────── */
  if (metodo === 'get' && url === '/api/ia/preventivo') {
    return responder(config, estadoPreventivoDemo())
  }
  /* ── Versionado operativo del modelo (HU-46) ───────────────────── */
  if (metodo === 'get' && url === '/api/ia/modelo/versiones') {
    return responder(config, listarVersionesDemo())
  }
  if (metodo === 'post' && url === '/api/ia/modelo/versiones') {
    const cuerpo = cuerpoJson(config)
    const resultado = registrarVersionDemo(cuerpo, actorDemo(config))
    if (!resultado.data) {
      if (cuerpo.activar === true && resultado.motivos) {
        // HU-46 esc. 2: el rechazo de «registrar y activar» también queda en la bitácora.
        registrarAuditoriaDemo('ACTIVAR_VERSION_MODELO_IA_RECHAZADO', `ia/modelo/versiones/${String(cuerpo.version)}/activar`,
          actorDemo(config), 'fallido',
          { motivo: 'criterios_no_cumplidos', motivos: resultado.motivos, codigos: resultado.codigos ?? [], al_registrar: true })
      }
      // Como /activar: el 409 de registrar y activar trae `codigos` junto al `detail`.
      fallar(config, resultado.status, resultado.detalle ?? 'Solicitud no válida', resultado.codigos ? { codigos: resultado.codigos } : {})
    }
    registrarAuditoriaDemo('REGISTRAR_VERSION_MODELO_IA', `ia/modelo/versiones/${resultado.data.version}`, actorDemo(config), 'exitoso', {
      version: resultado.data.version,
      model_hash: resultado.data.model_hash,
    })
    if (resultado.data.activa) {
      registrarAuditoriaDemo('ACTIVAR_VERSION_MODELO_IA', `ia/modelo/versiones/${resultado.data.version}/activar`, actorDemo(config), 'exitoso', {
        version: resultado.data.version,
        al_registrar: true,
      })
    }
    return responder(config, resultado.data, resultado.status)
  }
  const activarVersion = /^\/api\/ia\/modelo\/versiones\/([^/]+)\/activar$/.exec(url)
  if (metodo === 'post' && activarVersion) {
    const version = decodeURIComponent(activarVersion[1])
    const recurso = `ia/modelo/versiones/${version}/activar`
    const resultado = activarVersionDemo(version)
    if (!resultado.data) {
      // HU-46 esc. 2: el rechazo también queda en la bitácora; la activa no cambia.
      registrarAuditoriaDemo('ACTIVAR_VERSION_MODELO_IA_RECHAZADO', recurso, actorDemo(config), 'fallido',
        resultado.status === 404
          ? { motivo: 'version_no_registrada' }
          : { motivo: 'criterios_no_cumplidos', motivos: resultado.motivos ?? [], codigos: resultado.codigos ?? [] })
      // IA-B05: el 409 trae `codigos` junto al `detail`, uno por motivo y en el mismo orden.
      fallar(config, resultado.status, resultado.detalle ?? 'No se pudo activar la versión', resultado.codigos ? { codigos: resultado.codigos } : {})
    }
    registrarAuditoriaDemo('ACTIVAR_VERSION_MODELO_IA', recurso, actorDemo(config), 'exitoso', { version })
    return responder(config, resultado.data)
  }
  const desactivarVersion = /^\/api\/ia\/modelo\/versiones\/([^/]+)\/desactivar$/.exec(url)
  if (metodo === 'post' && desactivarVersion) {
    // P-12: sin versión activa, el preventivo no se carga y el riesgo vuelve a la línea base.
    const version = decodeURIComponent(desactivarVersion[1])
    const recurso = `ia/modelo/versiones/${version}/desactivar`.slice(0, 100)
    const cuerpo = cuerpoJson(config)
    // El backend guarda el motivo ya recortado (strip_whitespace).
    const motivo = typeof cuerpo.motivo === 'string' ? cuerpo.motivo.trim() : cuerpo.motivo
    const resultado = desactivarVersionDemo(version, cuerpo)
    if (!resultado.data) {
      // Como el backend: 404 y 409 quedan en la bitácora (un 422 no llega a la ruta).
      if (resultado.status === 404 || resultado.status === 409) {
        registrarAuditoriaDemo('DESACTIVAR_VERSION_MODELO_IA_RECHAZADO', recurso, actorDemo(config), 'fallido', {
          motivo: resultado.status === 409 ? 'version_no_activa' : 'version_no_registrada',
          justificacion: motivo,
        })
      }
      fallar(config, resultado.status, resultado.detalle ?? 'No se pudo desactivar la versión')
    }
    registrarAuditoriaDemo('DESACTIVAR_VERSION_MODELO_IA', recurso, actorDemo(config), 'exitoso', {
      version,
      motivo,
      model_hash: resultado.data.model_hash,
    })
    return responder(config, resultado.data)
  }
  const detalleInferencia = /^\/api\/ia\/inferencia\/([^/]+)$/.exec(url)
  if (metodo === 'get' && detalleInferencia) {
    const lectura = estadoDemo.lecturas.find((item) => item.id === detalleInferencia[1])
    if (!lectura) fallar(config, 404, 'Lectura no encontrada')
    const clase = lectura.nivel_riesgo
    // HU-18 esc. 4 / HU-47 esc. 1: el modelo es binario; la excursión crítica
    // es de la regla 2–8 °C y nunca se muestra como probabilidad del modelo.
    const probabilidades = clase === 'normal'
      ? { riesgo_preventivo: 0.08, normal: 0.92 }
      : clase === 'riesgo_preventivo'
        ? { riesgo_preventivo: 0.84, normal: 0.16 }
        : null
    // HU-47 esc. 2: se cruza con el versionado demo (HU-46) en el momento de la inferencia.
    const huboInferencia = lectura.estado_inferencia === 'completada' && Boolean(lectura.modelo_version)
    const registroVigente = huboInferencia ? registroActivoEnDemo(lectura.timestamp) : null
    const versionVigente = registroVigente?.version ?? null
    // La demo clasifica con su modelo experimental (demo-3.0.0, no activable):
    // solo una lectura clasificada por la versión activa en ese momento sería «aprobada».
    const aprobada = huboInferencia && versionVigente !== null && versionVigente === lectura.modelo_version
    const experimental = huboInferencia && !aprobada
    // B-13: misma forma que InferenciaLecturaResponse del backend.
    return responder(config, {
      lectura_id: lectura.id,
      device_id: lectura.device_id,
      timestamp_inferencia: lectura.timestamp,
      modelo_version: lectura.modelo_version,
      vector_features: {
        temperatura_interna: lectura.temperatura_interna,
        temperatura_ambiental: lectura.temperatura_ambiental,
        humedad_ambiental: lectura.humedad_ambiental,
      },
      probabilidades_por_clase: probabilidades,
      probabilidades_calibradas: probabilidades ? false : null,
      clasificacion_final: clase,
      confianza: null,
      origen_clasificacion: lectura.origen_clasificacion ?? null,
      version_era_activa_y_aprobada_en_ese_momento: huboInferencia ? versionVigente === lectura.modelo_version : null,
      version_activa_en_ese_momento: versionVigente,
      estado_inferencia: lectura.estado_inferencia,
      excursion_confirmada: lectura.excursion_confirmada,
      riesgo_efectivo: lectura.riesgo_efectivo,
      // HU-34 esc. 4: lo que se rotula, como `estado_riesgo` del backend.
      estado_riesgo: estadoRiesgoDe(lectura),
      ia_experimental: experimental || !huboInferencia,
      // HU-18 esc. 4: horizonte, esquema y política vigentes (gestionar_modelo_ia.py).
      horizonte_min: registroVigente?.horizonte_min ?? null,
      feature_schema_version: registroVigente?.feature_schema_version ?? null,
      politica_operativa: !huboInferencia ? null : aprobada ? 'aprobada' : 'experimental',
    })
  }

  /* ── Dispositivos (HU-30, HU-43, RF-18) ─────────────────────── */
  if (metodo === 'post' && url === '/api/dispositivos') {
    const cuerpo = cuerpoJson(config)
    const deviceId = String(cuerpo.device_id ?? '').trim()
    const nombre = String(cuerpo.nombre ?? '').trim()
    const ubicacion = String(cuerpo.ubicacion ?? '').trim()
    // B-12: mismo contrato que DispositivoAltaRequest del backend.
    const modelos = Array.isArray(cuerpo.sensores_habilitados) ? cuerpo.sensores_habilitados.map(String) : []
    if (!/^[A-Z0-9][A-Z0-9-]{2,39}$/.test(deviceId) || !nombre || !ubicacion || !modelos.includes('DS18B20') || !modelos.includes('SHT31')) {
      fallar(config, 422, 'Use un código válido y registre nombre, ubicación, DS18B20 y SHT31')
    }
    if (estadoDemo.dispositivos.some((dispositivo) => dispositivo.id === deviceId)) {
      fallar(config, 409, 'Ya existe un equipo con ese código')
    }
    const sensores = [
      { modelo: 'DS18B20', estado: 'ok', campo_telemetria: 'temperatura_interna' },
      { modelo: 'SHT31', estado: 'ok', campo_telemetria: 'temperatura_ambiental, humedad_ambiental' },
      { modelo: 'MC-38', estado: modelos.includes('MC-38') ? 'ok' : 'no_instalado', campo_telemetria: 'apertura_refrigerador' },
    ]
    const dispositivo = {
      id: deviceId,
      nombre,
      ubicacion,
      estado_conectividad: 'sin_registrar',
      estado_operativo: 'SIN_DATOS',
      ultimo_reporte_en: null,
      registrado_en: new Date().toISOString(),
      intervalo_reporte_segundos: INTERVALO_REPORTE_POR_DEFECTO,
      umbral_sin_datos_segundos: umbralSilencioSegundos(undefined),
      umbral_puerta_abierta_segundos: 120,
      sensores,
      buffer_littlefs: { pendientes: 0, limite: CAPACIDAD_BUFFER_NODO, desde: null, hasta: null, perdidas: 0 },
      ultimo_evento: null,
      estado_credencial_broker: 'pendiente',
      // HU-43: el alta emite la credencial; en la demo, como en EMQX Serverless,
      // el usuario del broker queda pendiente hasta confirmarlo.
      mqtt_token_activo: true,
      mqtt_credencial_actualizada_en: new Date().toISOString(),
      broker_pendiente: 'aprovisionar',
      broker_pendiente_motivo: 'modo_manual',
      broker_pendiente_desde: new Date().toISOString(),
      broker_pendiente_por: actorDemo(config),
      broker_confirmado_en: null,
      broker_confirmado_por: null,
      activo: true,
      firmware_version: 'sin_reportar',
      motivo_baja: null,
      descripcion_baja: null,
      dado_de_baja_en: null,
      reemplaza_a_device_id: null,
      fecha_ultima_calibracion: null,
      numero_certificado_calibracion: null,
      fecha_proxima_calibracion: null,
      margen_aviso_calibracion_dias: 30,
      observaciones_calibracion: null,
      fecha_instalacion: new Date().toISOString().slice(0, 10),
      instalado_por: actorDemo(config),
      observaciones_instalacion: null,
      responsable_nombre: null,
      responsable_email: null,
      responsable_telefono: null,
    }
    estadoDemo.dispositivos.push(dispositivo)
    // HU-49: como el backend, la configuración inicial consta en el historial
    // con origen «alta» (desde cuándo rigen la ubicación y los sensores).
    registrarCambioDispositivo(deviceId, 'ubicacion (alta)', null, ubicacion, config)
    registrarCambioDispositivo(deviceId, 'sensores_habilitados (alta)', null, modelos.join(', '), config)
    return responder(config, {
      ...dispositivo,
      credencial: {
        device_id: deviceId,
        token: tokenDemo(),
        generado_en: dispositivo.mqtt_credencial_actualizada_en,
        credencial_aprovisionada: null,
        mensaje_broker: MENSAJE_PENDIENTE_BROKER_DEMO,
        sesion_broker_cerrada: null,
      },
    }, 201)
  }
  if (metodo === 'get' && url === '/api/dispositivos') {
    // HTTP entrega arrays deserializados con identidad nueva. Snapshot evita
    // dejar memos de React apuntando al array mutable interno.
    return responder(config, estadoDemo.dispositivos.map((dispositivo) => ({ ...dispositivo })))
  }
  // HU-54: historial de incidentes SIN_DATOS (mismo contrato que el backend).
  if (metodo === 'get' && url === '/api/dispositivos/incidentes') {
    const limite = Number(params.limite ?? 100)
    const lista = estadoDemo.incidentesOperativos
      .filter((incidente) => !params.device_id || incidente.device_id === params.device_id)
      .sort((a, b) => Date.parse(b.detectado_en) - Date.parse(a.detectado_en))
      .slice(0, limite)
    return responder(config, lista.map((incidente) => ({ ...incidente })))
  }
  if (metodo === 'get' && url === '/api/dispositivos/estado-operativo') {
    const ahora = Date.now()
    const equipos = estadoDemo.dispositivos
      .map((dispositivo) => dispositivo as unknown as Dispositivo)
      .map((dispositivo) => {
        revisarSilencioDemo(dispositivo, ahora)
        return dispositivo
      })
    const eventosRecientes = estadoDemo.incidentesOperativos.filter((incidente) =>
      incidente.estado === 'activo' || ahora - Date.parse(incidente.detectado_en) < 7 * 24 * 60 * 60 * 1000,
    )
    const equiposConIncidencias = equipos.filter((dispositivo) => {
      const buffer = dispositivo.buffer_littlefs
      const tieneIncidente = eventosRecientes.some((evento) => evento.device_id === dispositivo.id)
      return dispositivo.estado_operativo !== 'OPERATIVO' ||
        (buffer?.pendientes ?? 0) > 0 ||
        (buffer?.perdidas ?? 0) > 0 ||
        (buffer?.brechas?.length ?? 0) > 0 ||
        tieneIncidente
    })
    const esConsultaTodos = params.todos === 'true' || params.todos === '1'
    const respuesta = (esConsultaTodos ? equipos : equiposConIncidencias)
      .map((dispositivo) => ({
        ...dispositivo,
        buffer_littlefs: bufferRespuestaDemo(dispositivo.buffer_littlefs),
        incidencias_operativas: eventosRecientes.filter((evento) => evento.device_id === dispositivo.id),
      }))
    return responder(config, respuesta)
  }
  const baja = /^\/api\/dispositivos\/([^/]+)\/baja$/.exec(url)
  if (metodo === 'post' && baja) {
    const d = estadoDemo.dispositivos.find((x) => x.id === baja[1])
    if (!d) fallar(config, 404, 'Dispositivo no encontrado')
    d.activo = false
    d.motivo_baja = String(cuerpoJson(config).motivo ?? 'reemplazo')
    d.dado_de_baja_en = new Date().toISOString()
    d.estado_credencial_broker = 'revocada'
    return responder(config, d)
  }
  // FE-003: mismo contrato que el backend (rutas plurales, motivo obligatorio,
  // token visible una sola vez). La demo no contacta EMQX.
  const rotarCredencial = /^\/api\/dispositivos\/([^/]+)\/credenciales\/rotar$/.exec(url)
  if (metodo === 'post' && rotarCredencial) {
    const dispositivo = dispositivoDemo(decodeURIComponent(rotarCredencial[1]))
    if (!dispositivo) fallar(config, 404, 'Dispositivo no encontrado')
    if (!dispositivo.activo) fallar(config, 409, 'El equipo está dado de baja')
    if (!String(cuerpoJson(config).motivo ?? '').trim()) fallar(config, 422, 'El motivo es obligatorio')
    const causa = cuerpoJson(config).causa ?? 'preventiva'
    if (causa !== 'preventiva' && causa !== 'compromiso') fallar(config, 422, 'Causa no admitida')
    const ahora = new Date().toISOString()
    dispositivo.estado_credencial_broker = 'activa'
    dispositivo.mqtt_token_activo = true
    dispositivo.mqtt_credencial_actualizada_en = ahora
    Object.assign(dispositivo, {
      broker_pendiente: 'aprovisionar', broker_pendiente_motivo: 'modo_manual',
      broker_pendiente_desde: ahora, broker_pendiente_por: actorDemo(config),
      rotacion_por_compromiso: Boolean(dispositivo.rotacion_por_compromiso) || causa === 'compromiso',
    })
    return responder(config, {
      device_id: dispositivo.id, token: tokenDemo(), generado_en: ahora,
      credencial_aprovisionada: null, mensaje_broker: MENSAJE_PENDIENTE_BROKER_DEMO, sesion_broker_cerrada: null,
      telemetria_retenida: causa === 'compromiso',
    })
  }
  const revocarCredencial = /^\/api\/dispositivos\/([^/]+)\/credenciales\/revocar$/.exec(url)
  if (metodo === 'post' && revocarCredencial) {
    const dispositivo = dispositivoDemo(decodeURIComponent(revocarCredencial[1]))
    if (!dispositivo) fallar(config, 404, 'Dispositivo no encontrado')
    if (!String(cuerpoJson(config).motivo ?? '').trim()) fallar(config, 422, 'El motivo es obligatorio')
    dispositivo.estado_credencial_broker = 'revocada'
    dispositivo.mqtt_token_activo = false
    dispositivo.mqtt_credencial_actualizada_en = new Date().toISOString()
    Object.assign(dispositivo, {
      broker_pendiente: 'retirar', broker_pendiente_motivo: 'modo_manual',
      broker_pendiente_desde: dispositivo.mqtt_credencial_actualizada_en, broker_pendiente_por: actorDemo(config),
    })
    // HU-44 esc. 3: como el backend en modo manual, informa lo que falta en el broker.
    return responder(config, {
      device_id: dispositivo.id, revocada_en: dispositivo.mqtt_credencial_actualizada_en,
      credencial_broker_retirada: null, sesion_broker_cerrada: null,
      broker_pendiente: 'retirar', broker_pendiente_motivo: 'modo_manual',
      mensaje_broker: `Pendiente en el broker. Retire el usuario «${dispositivo.id}» en la consola de EMQX y confirme la operación en el sistema.`,
    })
  }
  // HU-43/HU-44: el administrador confirma lo hecho en la consola del broker.
  const confirmarBroker = /^\/api\/dispositivos\/([^/]+)\/broker\/confirmar$/.exec(url)
  if (metodo === 'post' && confirmarBroker) {
    const dispositivo = dispositivoDemo(decodeURIComponent(confirmarBroker[1]))
    if (!dispositivo) fallar(config, 404, 'Dispositivo no encontrado')
    if (!dispositivo.broker_pendiente) fallar(config, 409, 'El dispositivo no tiene ninguna operación pendiente en el broker')
    Object.assign(dispositivo, {
      broker_pendiente: null, broker_pendiente_motivo: null, broker_pendiente_desde: null, broker_pendiente_por: null,
      broker_confirmado_en: new Date().toISOString(), broker_confirmado_por: actorDemo(config),
      rotacion_por_compromiso: false,
    })
    return responder(config, { ...dispositivo })
  }
  // HU-44 (caso E): en la demo no hay nodo que firme; se responde sin cambios.
  const reenviarDesafio = /^\/api\/dispositivos\/([^/]+)\/credenciales\/reenviar-desafio$/.exec(url)
  if (metodo === 'post' && reenviarDesafio) {
    const dispositivo = dispositivoDemo(decodeURIComponent(reenviarDesafio[1]))
    if (!dispositivo) fallar(config, 404, 'Dispositivo no encontrado')
    if (!dispositivo.posesion_pendiente) fallar(config, 409, 'El dispositivo no espera una prueba de posesión')
    return responder(config, { ...dispositivo })
  }
  const simulacionIoT = /^\/api\/demo\/dispositivos\/([^/]+)\/simulacion$/.exec(url)
  if (metodo === 'post' && simulacionIoT) {
    const dispositivo = dispositivoDemo(simulacionIoT[1])
    if (!dispositivo) fallar(config, 404, 'Dispositivo no encontrado')
    const escenario = String(cuerpoJson(config).escenario ?? '')
    const cuerpoSimulacion = cuerpoJson(config)
    const sensores = (dispositivo.sensores ?? []) as Array<{ modelo: string; estado: string }>
    const buffer: BufferLittleFS = dispositivo.buffer_littlefs ?? {
      pendientes: 0,
      limite: CAPACIDAD_BUFFER_NODO,
      desde: null,
      hasta: null,
      perdidas: 0,
      brechas: [],
    }
    const ahora = Date.now()
    const momento = (milisegundos: number) => new Date(ahora - milisegundos).toISOString()
    const umbralSilencio = Number(cuerpoSimulacion.umbral_sin_datos_segundos)
    const umbralPuerta = Number(cuerpoSimulacion.umbral_puerta_abierta_segundos)
    if (Number.isFinite(umbralSilencio) && umbralSilencio >= 30 && umbralSilencio <= 600) {
      dispositivo.umbral_sin_datos_segundos = Math.round(umbralSilencio)
    }
    if (Number.isFinite(umbralPuerta) && umbralPuerta >= 30 && umbralPuerta <= 1800) {
      dispositivo.umbral_puerta_abierta_segundos = Math.round(umbralPuerta)
    }
    if (escenario === 'sin_datos') {
      // Deja MQTT en línea para mostrar que watchdog se basa en lecturas
      // recibidas y funciona incluso si el LWT no reporta desconexión.
      dispositivo.estado_conectividad = 'online'
      dispositivo.estado_operativo = 'SIN_DATOS'
      dispositivo.ultimo_reporte_en = momento(umbralSilencioSegundos(dispositivo) * 1000 + 1000)
      const limiteLectura = Date.parse(dispositivo.ultimo_reporte_en)
      const desfase = ahora - limiteLectura + 2_000
      for (const lectura of estadoDemo.lecturas) {
        if (lectura.device_id !== dispositivo.id || Date.parse(lectura.timestamp) <= limiteLectura) continue
        lectura.timestamp = new Date(Date.parse(lectura.timestamp) - desfase).toISOString()
        if (lectura.captured_at) lectura.captured_at = new Date(Date.parse(lectura.captured_at) - desfase).toISOString()
        if (lectura.received_at) lectura.received_at = new Date(Date.parse(lectura.received_at) - desfase).toISOString()
      }
      buffer.pendientes = Math.max(buffer.pendientes, 3)
      buffer.desde ??= momento(180_000)
      buffer.hasta = dispositivo.ultimo_reporte_en
      revisarSilencioDemo(dispositivo, ahora)
    } else if (escenario === 'buffer_pendiente') {
      dispositivo.estado_conectividad = 'offline'
      dispositivo.estado_operativo = 'OPERATIVO'
      dispositivo.ultimo_reporte_en = momento(0)
      buffer.pendientes = 12
      buffer.desde = momento(360_000)
      buffer.hasta = momento(0)
      buffer.rango_estimado = false
      buffer.reportado_en = momento(0)
    } else if (escenario === 'buffer_lleno') {
      dispositivo.estado_conectividad = 'offline'
      dispositivo.estado_operativo = 'OPERATIVO'
      dispositivo.ultimo_reporte_en = momento(0)
      buffer.pendientes = buffer.limite
      buffer.desde = momento(3_600_000)
      buffer.hasta = momento(0)
      buffer.rango_estimado = false
      buffer.reportado_en = momento(0)
      buffer.perdidas += 3
      // HU-48 esc. 2: el episodio sigue abierto mientras el nodo no pueda almacenar.
      buffer.brechas = [
        ...(buffer.brechas ?? []).map((b) => (b.abierta ? { ...b, abierta: false, cerrada_en: momento(5 * 60_000) } : b)),
        brechaBufferDemo(momento(5 * 60_000), momento(0), 3, true, momento(0)),
      ]
    } else if (escenario === 'falla_sensor') {
      const sensor = sensores.find((item) => item.modelo === 'DS18B20')
      if (sensor) sensor.estado = 'error'
      dispositivo.estado_conectividad = 'online'
      dispositivo.estado_operativo = 'FALLA_SENSOR'
      dispositivo.ultimo_reporte_en = momento(0)
      if (dispositivo.id === 'FARM-01-CDL') {
        const previa = estadoDemo.lecturas.at(-1)
        estadoDemo.lecturas.push({
          ...(previa ?? {} as LecturaTermica),
          id: `lec-falla-demo-${Date.now()}`,
          device_id: dispositivo.id,
          timestamp: momento(0),
          schema_version: 1,
          boot_id: 'demo-boot-fault-01',
          seq_no: (previa?.seq_no ?? 0) + 1,
          captured_at: momento(0),
          received_at: momento(0),
          time_quality: 'synced',
          temperatura_interna: null,
          nivel_riesgo: null,
          riesgo_efectivo: null,
          excursion_confirmada: false,
          confianza_ia: null,
          modelo_version: null,
          origen_clasificacion: 'fallo_sensor',
          estado_inferencia: 'omitida',
          motivo_no_inferencia: 'SENSOR_FAULT',
          estado_sensores: { temperatura_interna: 'invalido', temperatura_ambiental: 'valido', humedad_ambiental: 'valido' },
        })
      }
    } else if (escenario === 'recuperar') {
      dispositivo.estado_conectividad = 'online'
      dispositivo.estado_operativo = 'OPERATIVO'
      dispositivo.ultimo_reporte_en = momento(0)
      for (const sensor of sensores) if (sensor.modelo === 'DS18B20' && sensor.estado === 'error') sensor.estado = 'ok'
      const lecturasRecuperadas = generarLecturasBuffer(
        dispositivo.id,
        buffer.desde,
        buffer.hasta,
        buffer.pendientes,
      )
      if (lecturasRecuperadas.length > 0) {
        estadoDemo.lecturas.push(...lecturasRecuperadas)
        estadoDemo.lecturas.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))
      }
      buffer.pendientes = 0
      buffer.desde = null
      buffer.hasta = null
      buffer.rango_estimado = false
      buffer.reportado_en = momento(0)
      buffer.ultima_sincronizacion_en = momento(0)
      // HU-48 esc. 3: con la conexión de vuelta el episodio de buffer lleno se cierra.
      buffer.brechas = (buffer.brechas ?? []).map((b) => (b.abierta ? { ...b, abierta: false, cerrada_en: momento(0), actualizada_en: momento(0) } : b))
      // HU-07: el nodo sincroniza su reloj y el backend reancla las lecturas sin hora.
      simularRelojSinSincronizarDemo(false)
      dispositivo.ultimo_evento = {
        schema_version: '1.0',
        boot_id: `demo-recovery-${Date.now()}`,
        seq_no: Number(dispositivo.ultimo_evento?.seq_no ?? 0) + 1,
        captured_at: momento(0),
        received_at: momento(0),
        time_quality: 'sntp_synced',
      }
      if (dispositivo.id === 'FARM-01-CDL') generarLecturaEnVivo()
    } else if (escenario === 'puerta_abierta' || escenario === 'puerta_cerrada') {
      dispositivo.estado_conectividad = 'online'
      dispositivo.ultimo_reporte_en = momento(0)
      // HU-35: la puerta queda así hasta el próximo escenario; abierta, sigue
      // sumando segundos desde 4 min (más que el umbral por defecto).
      forzarPuertaDemo(escenario === 'puerta_abierta', escenario === 'puerta_abierta' ? 240 : 0)
      generarLecturaEnVivo()
    } else if (escenario === 'sin_hora') {
      // HU-07 (H2): arranque sin hora sincronizada. Las lecturas llegan sin
      // hora de captura ni clasificación IA hasta «Recuperar y sincronizar».
      dispositivo.estado_conectividad = 'online'
      dispositivo.ultimo_reporte_en = momento(0)
      simularRelojSinSincronizarDemo(true)
      generarLecturaEnVivo()
    } else if (escenario === 'excursion_critica' || escenario === 'riesgo_preventivo') {
      // Una lectura fuera de rango (o junto al límite) y su alerta PENDIENTE
      // con evidencia, que llega a las pantallas abiertas por el stream demo,
      // como llegaría por SSE desde el backend.
      const critica = escenario === 'excursion_critica'
      const temperatura = critica ? 8.6 : 7.4
      const nivel = critica ? 'excursion_critica' : 'riesgo_preventivo'
      const previa = estadoDemo.lecturas.filter((l) => l.device_id === dispositivo.id).at(-1)
      dispositivo.estado_conectividad = 'online'
      dispositivo.ultimo_reporte_en = momento(0)
      const lectura: LecturaTermica = {
        ...(previa ?? ({} as LecturaTermica)),
        id: `lec-sim-${ahora}`,
        device_id: dispositivo.id,
        timestamp: momento(0),
        seq_no: (previa?.seq_no ?? 0) + 1,
        captured_at: momento(0),
        received_at: momento(0),
        temperatura_interna: temperatura,
        nivel_riesgo: nivel,
        riesgo_efectivo: nivel,
        excursion_confirmada: critica,
        estado_conectividad: 'online',
        origen_clasificacion: 'random_forest',
        estado_inferencia: 'completada',
        motivo_no_inferencia: null,
      }
      estadoDemo.lecturas.push(lectura)
      const alerta: AlertaTermica = {
        id: `al-sim-${ahora}`,
        reading_id: lectura.id ?? '',
        device_id: dispositivo.id,
        nivel_riesgo: nivel,
        mensaje: critica
          ? `Temperatura interna ${temperatura.toFixed(1)} °C fuera del rango de conservación 2–8 °C`
          : `Temperatura interna ${temperatura.toFixed(1)} °C se acerca al límite del rango 2–8 °C`,
        revisada: false,
        revisada_por: null,
        created_at: momento(0),
        estado: 'pendiente',
        reconocida_en: null,
        atendida_en: null,
        iniciada_en: momento(10 * 60_000),
        temperatura_pico: temperatura,
        duracion_s: 600,
        historica: false,
        notificada_en: null,
        notificacion_intentos: 0,
      }
      estadoDemo.alertas.push(alerta)
      emitirSseDemo({ lectura, alerta })
    } else {
      fallar(config, 422, 'Escenario demo desconocido')
    }
    revisarSilencioDemo(dispositivo, Date.now())
    dispositivo.buffer_littlefs = buffer
    return responder(config, { device_id: dispositivo.id, escenario, demo: true, dispositivo: { ...dispositivo } })
  }
  const dispositivoCalibracion = /^\/api\/dispositivos\/([^/]+)\/calibracion$/.exec(url)
  if (metodo === 'patch' && dispositivoCalibracion) {
    const deviceId = dispositivoCalibracion[1]
    const dispositivo = dispositivoDemo(deviceId)
    if (!dispositivo) fallar(config, 404, 'Dispositivo no encontrado')
    const cuerpo = cuerpoJson(config)
    const fecha = String(cuerpo.fecha_calibracion ?? '')
    const certificado = String(cuerpo.numero_certificado ?? '')
    // HU-30: mismo contrato que CalibracionRequest (fecha del certificado y margen).
    const vencimiento = String(cuerpo.fecha_vencimiento ?? '')
    const margen = Number(cuerpo.margen_aviso_dias ?? 30)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || !certificado.trim() || !(vencimiento > fecha) || !Number.isInteger(margen) || margen < 1 || margen > 365) {
      fallar(config, 422, 'La fecha, el certificado, el vencimiento y el margen de aviso son obligatorios')
    }
    cambiarCampoDispositivo(dispositivo, deviceId, 'fecha_ultima_calibracion', fecha, config)
    cambiarCampoDispositivo(dispositivo, deviceId, 'numero_certificado_calibracion', certificado, config)
    cambiarCampoDispositivo(
      dispositivo,
      deviceId,
      'fecha_proxima_calibracion',
      vencimiento,
      config,
    )
    dispositivo.margen_aviso_calibracion_dias = margen
    if (cuerpo.observaciones !== undefined) {
      cambiarCampoDispositivo(
        dispositivo,
        deviceId,
        'observaciones_calibracion',
        cuerpo.observaciones,
        config,
      )
    }
    return responder(config, dispositivo)
  }
  const dispositivoInstalacion = /^\/api\/dispositivos\/([^/]+)\/instalacion$/.exec(url)
  if (metodo === 'patch' && dispositivoInstalacion) {
    const deviceId = dispositivoInstalacion[1]
    const dispositivo = dispositivoDemo(deviceId)
    if (!dispositivo) fallar(config, 404, 'Dispositivo no encontrado')
    const cuerpo = cuerpoJson(config)
    if (cuerpo.ubicacion !== undefined) {
      cambiarCampoDispositivo(dispositivo, deviceId, 'ubicacion', cuerpo.ubicacion, config)
    }
    if (cuerpo.fecha_instalacion !== undefined) {
      cambiarCampoDispositivo(dispositivo, deviceId, 'fecha_instalacion', cuerpo.fecha_instalacion, config)
      cambiarCampoDispositivo(dispositivo, deviceId, 'instalado_por', actorDemo(config), config)
    }
    if (cuerpo.observaciones !== undefined) {
      cambiarCampoDispositivo(
        dispositivo,
        deviceId,
        'observaciones_instalacion',
        cuerpo.observaciones,
        config,
      )
    }
    return responder(config, dispositivo)
  }
  const dispositivoResponsable = /^\/api\/dispositivos\/([^/]+)\/responsable$/.exec(url)
  if (metodo === 'patch' && dispositivoResponsable) {
    const deviceId = dispositivoResponsable[1]
    const dispositivo = dispositivoDemo(deviceId)
    if (!dispositivo) fallar(config, 404, 'Dispositivo no encontrado')
    const cuerpo = cuerpoJson(config)
    const campos = [
      ['nombre', 'responsable_nombre'],
      ['email', 'responsable_email'],
      ['telefono', 'responsable_telefono'],
    ] as const
    for (const [origen, destino] of campos) {
      if (cuerpo[origen] !== undefined) {
        cambiarCampoDispositivo(dispositivo, deviceId, destino, cuerpo[origen], config)
      }
    }
    return responder(config, dispositivo)
  }
  const historialDispositivo = /^\/api\/dispositivos\/([^/]+)\/historial-configuracion$/.exec(url)
  if (metodo === 'get' && historialDispositivo) {
    const deviceId = historialDispositivo[1]
    if (!dispositivoDemo(deviceId)) fallar(config, 404, 'Dispositivo no encontrado')
    return responder(config, describirHistorialDemo([...(historialConfiguracionDemo.get(deviceId) ?? [])], params))
  }

  /* ── Sesión ──────────────────────────────────────────────────── */
  if (metodo === 'post' && url === '/api/auth/logout') {
    return responder(config, null, 204)
  }

  /* ── Estado del servicio (HU-12 esc. 4, HU-55, HU-29 esc. 3) ─── */
  // Como `require_roles(ADMINISTRADOR)` del backend: sin sesión 401, con otro rol 403.
  if (metodo === 'get' && url === '/health/detalle') {
    exigirRolDemo(config, [], 'health/detalle')
    return responder(config, estadoServicioDemo())
  }

  /* ── Usuarios y auditoría ───────────────────────────────────── */
  if (metodo === 'get' && url === '/api/usuarios') {
    return responder(config, estadoDemo.usuarios.map((usuario) => ({ ...usuario })))
  }
  if (metodo === 'post' && url === '/api/usuarios') {
    const cuerpo = cuerpoJson(config)
    const email = String(cuerpo.email ?? '').toLowerCase()
    if (estadoDemo.usuarios.some((u) => u.email === email)) {
      fallar(config, 409, 'Ya existe un usuario con ese correo')
    }
    // Misma política que `PasswordNueva` del backend.
    const password = String(cuerpo.password ?? '')
    if (password.length < 10 || !/\p{L}/u.test(password) || !/\d/.test(password)) {
      fallar(config, 422, 'La contraseña debe tener al menos 10 caracteres, con letras y números')
    }
    const telefono = typeof cuerpo.telefono === 'string' && cuerpo.telefono ? `${cuerpo.telefono.slice(0, 3)}••••••${cuerpo.telefono.slice(-3)}` : null
    const nuevo = {
      id: `u-vivo-${Date.now()}`,
      nombre: String(cuerpo.nombre ?? ''),
      email,
      rol: (cuerpo.rol ?? 'tecnico') as Rol,
      is_active: true,
      motivo_desactivacion: null,
      desactivado_en: null,
      debe_cambiar_password: true,
      telefono,
    }
    passwordsDemo.set(email, password)
    estadoDemo.usuarios.unshift(nuevo)
    // La demo «envía» el correo de activación: el alta lo informa.
    return responder(config, { ...nuevo, codigo_activacion_emitido: true }, 201)
  }
  const desactivarUsuario = /^\/api\/usuarios\/([^/]+)\/desactivar$/.exec(url)
  if (metodo === 'patch' && desactivarUsuario) {
    const usuario = usuarioDemo(desactivarUsuario[1])
    if (!usuario) fallar(config, 404, 'Usuario no encontrado')
    if (!usuario.is_active) fallar(config, 409, 'El usuario ya está desactivado')
    const motivo = String(cuerpoJson(config).motivo ?? '')
    if (!MOTIVOS_DESACTIVACION.includes(motivo as (typeof MOTIVOS_DESACTIVACION)[number])) {
      fallar(config, 422, 'Motivo de desactivación inválido')
    }
    usuario.is_active = false
    usuario.motivo_desactivacion = motivo
    usuario.desactivado_en = new Date().toISOString()
    return responder(config, usuario)
  }
  const cambiarRolUsuario = /^\/api\/usuarios\/([^/]+)\/rol$/.exec(url)
  if (metodo === 'patch' && cambiarRolUsuario) {
    const usuario = usuarioDemo(cambiarRolUsuario[1])
    if (!usuario) fallar(config, 404, 'Usuario no encontrado')
    const rol = cuerpoJson(config).rol
    if (typeof rol !== 'string' || !ROLES.includes(rol as Rol)) {
      fallar(config, 422, 'Rol inválido')
    }
    usuario.rol = rol as Rol
    return responder(config, usuario)
  }
  const temporalUsuario = /^\/api\/usuarios\/([^/]+)\/(restablecer-password|reactivar)$/.exec(url)
  if (metodo === 'post' && temporalUsuario) {
    const usuario = usuarioDemo(decodeURIComponent(temporalUsuario[1]))
    if (!usuario) fallar(config, 404, 'Usuario no encontrado')
    const reactivar = temporalUsuario[2] === 'reactivar'
    if (reactivar && usuario.is_active) fallar(config, 409, 'El usuario ya está activo')
    if (!reactivar && !usuario.is_active) fallar(config, 409, 'El usuario está desactivado')
    if (reactivar) {
      usuario.is_active = true
      usuario.motivo_desactivacion = null
      usuario.desactivado_en = null
    }
    usuario.debe_cambiar_password = true
    const bytes = crypto.getRandomValues(new Uint8Array(12))
    const temporal = `Tmp${Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('')}7`
    passwordsDemo.set(usuario.email, temporal)
    return responder(config, { usuario: { ...usuario }, password_temporal: temporal })
  }
  if (metodo === 'get' && url === '/api/auditoria') {
    return responder(config, auditoriaFiltrada(params).slice(0, Number(params.limite ?? 100)))
  }
  // HU-42 esc. 1 / HU-50 esc. 4: exportación CSV del servidor (mismo formato
  // que el backend: BOM, línea de alcance, columnas y la propia exportación auditada).
  if (metodo === 'get' && url === '/api/auditoria/exportar') {
    const filas = auditoriaFiltrada(params)
    const MAX = 10_000
    const celda = (valor: unknown) => {
      let texto = valor == null ? '' : String(valor)
      if (/^[=+\-@\t\r]/.test(texto)) texto = `'${texto}`
      return /[",\r\n]/.test(texto) ? `"${texto.replaceAll('"', '""')}"` : texto
    }
    const lineas = ['# ColdCare — bitácora de auditoría. Supervisión y evidencia técnica de los controles registrados por el sistema. No constituye una certificación de seguridad ni la confirmación de un ataque.']
    if (filas.length > MAX) lineas.push(`# Exportación recortada a las ${MAX} filas más recientes del filtro.`)
    lineas.push('fecha_utc,id,usuario_id,accion,resultado,recurso,ip_origen,detalle')
    for (const r of filas.slice(0, MAX)) {
      lineas.push([new Date(r.created_at).toISOString(), r.id, r.usuario_id ?? '', r.accion, r.resultado ?? 'exitoso', r.recurso, r.ip_origen ?? '', JSON.stringify(r.detalle ?? {})].map(celda).join(','))
    }
    registrarAuditoriaDemo('EXPORTAR_BITACORA', 'auditoria/exportar', actorDemo(config), 'exitoso', { filas: Math.min(filas.length, MAX), truncado: filas.length > MAX })
    const nombre = `bitacora_${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}.csv`
    return responder(config, new Blob([`\uFEFF${lineas.join('\r\n')}\r\n`], { type: 'text/csv;charset=utf-8' }) as unknown, 200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${nombre}"`,
    })
  }

  fallar(config, 404, `Ruta demo no implementada: ${metodo.toUpperCase()} ${url}`)
}

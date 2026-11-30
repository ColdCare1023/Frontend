export interface Dispositivo {
  id: string
  nombre: string | null
  ubicacion: string | null
  estado_conectividad: string
  // HU-13: desde cuándo rige `estado_conectividad` («Desconectado desde…»).
  conectividad_cambiada_en?: string | null
  activo: boolean
  firmware_version: string
  motivo_baja: string | null
  descripcion_baja: string | null
  dado_de_baja_en: string | null
  reemplaza_a_device_id: string | null
  // HU-30: estado de calibración del sensor.
  fecha_ultima_calibracion: string | null
  numero_certificado_calibracion: string | null
  fecha_proxima_calibracion: string | null
  margen_aviso_calibracion_dias?: number | null
  observaciones_calibracion: string | null
  // HU-51: metadatos de instalación.
  fecha_instalacion: string | null
  instalado_por: string | null
  observaciones_instalacion: string | null
  /**
   * HU-51 esc. 2: responsable físico de la instalación (texto libre, ≤ 120).
   * Opcional: un backend anterior no lo envía y `instalado_por` (quien la
   * registró) sigue siendo la única referencia.
   */
  responsable_instalacion?: string | null
  // HU-53/HU-54: responsable registrado (destinatario de notificaciones).
  responsable_nombre: string | null
  responsable_email: string | null
  responsable_telefono: string | null
  // HU-19/HU-33/HU-48/HU-51/HU-55: telemetría y estado IoT del nodo.
  registrado_en?: string | null
  ultimo_reporte_en?: string | null
  intervalo_reporte_segundos?: number
  umbral_sin_datos_segundos?: number
  /** HU-35: umbral de puerta abierta prolongada que aplica el backend. */
  umbral_puerta_abierta_segundos?: number | null
  // HU-44: MONITOREO_SUSPENDIDO = telemetría retenida por rotación por compromiso.
  estado_operativo?: 'OPERATIVO' | 'SIN_DATOS' | 'FALLA_SENSOR' | 'MONITOREO_SUSPENDIDO'
  incidencias_operativas?: IncidenteOperativo[]
  sensores?: SensorIoT[]
  buffer_littlefs?: BufferLittleFS
  ultimo_evento?: SobreTelemetria | null
  estado_credencial_broker?: EstadoCredencial
  // HU-44 / FE-003: estado de la credencial MQTT según el backend (nunca el token).
  mqtt_token_activo?: boolean
  mqtt_credencial_actualizada_en?: string | null
  // BE-015: dispositivo de demostración (admite lecturas `simulated`).
  es_demo?: boolean
  // HU-43/HU-44: operación en el broker que falta confirmar en la consola
  // (EMQX Serverless). Mientras no sea null, la consola no refleja la credencial.
  broker_pendiente?: OperacionBroker | null
  broker_pendiente_motivo?: string | null
  broker_pendiente_desde?: string | null
  broker_pendiente_por?: string | null
  broker_confirmado_en?: string | null
  broker_confirmado_por?: string | null
  // HU-44: rotación por compromiso en curso: el backend retiene la telemetría
  // del nodo (sin acuse; queda en LittleFS) hasta que, con la consola
  // confirmada, el nodo prueba que tiene el token nuevo.
  rotacion_por_compromiso?: boolean
  // HU-44: consola confirmada; falta la prueba de posesión del nodo.
  posesion_pendiente?: boolean
  // HU-54: último `estado_nodo` recibido (latido del nodo).
  ultimo_latido_en?: string | null
}

/**
 * HU-43/HU-44: operaciones del broker que pueden quedar pendientes. HU-44
 * esc. 3: «expulsar_sesion» = la credencial se retiró pero el broker no cerró
 * la sesión abierta; confirmarla en el sistema reintenta la expulsión.
 */
export const OPERACIONES_BROKER = ['aprovisionar', 'retirar', 'expulsar_sesion'] as const
export type OperacionBroker = (typeof OPERACIONES_BROKER)[number]

/** B-16: capacidad nominal del buffer LittleFS del nodo (300 archivos × 100 lecturas). */
export const CAPACIDAD_BUFFER_LITTLEFS = 30_000
/** Intervalo de captura de fábrica del nodo, en segundos. */
export const INTERVALO_REPORTE_POR_DEFECTO = 10
/** HU-54: ciclos de captura perdidos antes de declarar SIN_DATOS. */
export const N_INTERVALOS_SIN_DATOS = 3

/**
 * B-17 / HU-54: umbral de silencio del nodo. Usa el que calcula el backend
 * (N × intervalo del dispositivo); si no llegó, N × el intervalo conocido.
 */
export function umbralSilencioSegundos(dispositivo: Pick<Dispositivo, 'umbral_sin_datos_segundos' | 'intervalo_reporte_segundos'> | null | undefined): number {
  if (dispositivo?.umbral_sin_datos_segundos) return dispositivo.umbral_sin_datos_segundos
  return N_INTERVALOS_SIN_DATOS * (dispositivo?.intervalo_reporte_segundos || INTERVALO_REPORTE_POR_DEFECTO)
}

export type EstadoCredencial = 'activa' | 'pendiente' | 'error' | 'revocada' | 'sin_reportar'

/**
 * FE-003: el backend informa `mqtt_token_activo`; la demo además modela
 * estados intermedios. Una credencial inactiva con fecha de actualización fue
 * revocada; sin fecha, nunca se emitió.
 */
export function estadoCredencial(dispositivo: Dispositivo): EstadoCredencial {
  if (dispositivo.estado_credencial_broker) return dispositivo.estado_credencial_broker
  if (dispositivo.mqtt_token_activo) return 'activa'
  return dispositivo.mqtt_credencial_actualizada_en ? 'revocada' : 'sin_reportar'
}

/** Respuesta de la rotación (y del alta): el token en claro solo existe en ella. */
export interface CredencialRotada {
  device_id: string
  token: string
  generado_en: string
  /** true: aprovisionada en el broker; false: el broker la rechazó; null: pendiente en la consola. */
  credencial_aprovisionada?: boolean | null
  /** Instrucción cuando el aprovisionamiento no fue automático. */
  mensaje_broker?: string | null
  /** true: el broker cerró la sesión anterior; null: API del broker no configurada. */
  sesion_broker_cerrada: boolean | null
  /** HU-44: rotación por compromiso pendiente en la consola: la telemetría se retiene. */
  telemetria_retenida?: boolean
  /** HU-44 esc. 3 (aditivos): pendiente en el broker, resultado global y evento unificado. */
  broker_pendiente?: OperacionBroker | null
  broker_pendiente_motivo?: string | null
  resultado_broker?: ResultadoBroker | null
  evento_id?: string | null
}

/** HU-44 esc. 3: resultado de una rotación o revocación en el broker (evento OPERACION_CREDENCIAL_DISPOSITIVO). */
export type ResultadoBroker = 'sincronizado' | 'broker_pendiente' | 'error'

/**
 * HU-44 esc. 3: la baja también revoca la credencial. Campos aditivos de
 * `DispositivoBajaResponse` con lo que hizo el broker; ausentes en backends
 * anteriores.
 */
export interface ResultadoBajaBroker {
  credencial_broker_retirada?: boolean | null
  sesion_broker_cerrada?: boolean | null
  broker_pendiente?: OperacionBroker | null
  mensaje_broker?: string | null
  resultado_broker?: ResultadoBroker | null
  evento_id?: string | null
}

/** Solo «sincronizado» es éxito; sin `resultado_broker` (backend anterior) no se sabe y se conserva el aviso de siempre. */
export function bajaCompletaEnBroker(baja: ResultadoBajaBroker | null | undefined): boolean {
  if (!baja?.resultado_broker) return true
  return baja.resultado_broker === 'sincronizado'
}

/**
 * HU-44 esc. 3: respuesta de la revocación. En el backend la credencial queda
 * revocada de inmediato; esto dice qué hizo el broker.
 */
export interface RevocacionCredencial {
  device_id: string
  revocada_en: string
  /** true: el broker retiró el usuario; false: su API falló; null: no se intentó (modo manual o sin API). */
  credencial_broker_retirada?: boolean | null
  /** true: cerró la sesión abierta (o no había); false: no la cerró; null: API del broker no configurada. */
  sesion_broker_cerrada?: boolean | null
  broker_pendiente?: OperacionBroker | null
  broker_pendiente_motivo?: string | null
  /** Instrucción del backend cuando el broker no completó la revocación. */
  mensaje_broker?: string | null
  /** HU-44 esc. 3: resultado global; ausente en backends anteriores. */
  resultado_broker?: ResultadoBroker | null
  evento_id?: string | null
}

/**
 * HU-44 esc. 3: la revocación solo se informa como completa si el broker retiró
 * la credencial y no dejó la sesión abierta. Sin cuerpo no se sabe: no lo está.
 */
export function revocacionCompletaEnBroker(revocacion: RevocacionCredencial | null | undefined): boolean {
  if (revocacion?.resultado_broker) return revocacion.resultado_broker === 'sincronizado'
  return revocacion?.credencial_broker_retirada === true && revocacion.sesion_broker_cerrada !== false
}

/** HU-44: «compromiso» = el token anterior se filtró (retiene la telemetría hasta confirmar la consola). */
export type CausaRotacion = 'preventiva' | 'compromiso'

/** HU-43: el alta devuelve el dispositivo y su credencial inicial. */
export interface DispositivoAlta extends Dispositivo {
  credencial: CredencialRotada
}

export interface SensorIoT {
  modelo: 'DS18B20' | 'SHT31' | 'MC-38'
  estado: 'ok' | 'error' | 'no_instalado'
  campo_telemetria: string
}

/**
 * HU-48: buffer LittleFS del nodo según su último `estado_nodo` (persistido
 * en el backend) y brechas por capacidad agotada.
 */
export interface BufferLittleFS {
  pendientes: number
  limite: number
  /** Ocupación que informa el nodo (0-100). */
  ocupacion_pct?: number | null
  /** Rango temporal de los pendientes; null si no hay pendientes. */
  desde: string | null
  hasta: string | null
  /** El firmware no informó el rango: se estimó (última lectura persistida → último latido). */
  rango_estimado?: boolean
  /** Contador persistente del nodo de muestras que no pudo almacenar. */
  perdidas: number
  /** Lecturas rechazadas que el nodo apartó para no bloquear la cola (HU-07). */
  cuarentena?: number | null
  /** Cuándo llegó al backend el último `estado_nodo`. */
  reportado_en?: string | null
  /** El backend las entrega de la más reciente a la más antigua: ver `brechasRecientes`. */
  brechas?: BrechaTelemetria[]
  ultima_sincronizacion_en?: string | null
}

/** Incidente operativo separado de riesgo térmico y clasificación IA. */
export interface IncidenteOperativo {
  id: string
  device_id: string
  // HU-44: durante una rotación por compromiso, monitoreo suspendido o
  // excursión crítica de origen no verificado.
  tipo: 'sin_datos' | 'monitoreo_suspendido' | 'excursion_no_verificada' | 'sensor_fault' | 'colision_clave'
  estado: 'activo' | 'resuelto'
  detectado_en: string
  ultimo_reporte_en: string | null
  umbral_silencio_segundos: number
  recuperado_en: string | null
  /** HU-54: cuándo salió el aviso por correo del incidente persistente. */
  notificado_en?: string | null
  /** HU-44: lectura que disparó la excursión no verificada. */
  detalle?: { temperatura_interna?: number | null; captured_at?: string | null; origen?: string } | null
}

/**
 * HU-48 esc. 2: tramo en que LittleFS estuvo lleno y el nodo no pudo
 * almacenar muestras nuevas. `desde`/`hasta` son null si el nodo no tenía
 * hora al perderlas: entonces se identifica por arranque y número de muestra.
 */
export interface BrechaTelemetria {
  desde: string | null
  hasta: string | null
  muestras_perdidas: number
  /** Igual que `muestras_perdidas` (nombre del backend actual). */
  perdidas?: number
  causa: 'buffer_agotado'
  /** Causa tal como la informó el nodo (p. ej. «buffer_lleno»). */
  causa_nodo?: string
  descripcion?: string
  /** El episodio sigue abierto: el nodo aún no puede almacenar. */
  abierta?: boolean
  registrada_en: string
  actualizada_en?: string
  cerrada_en?: string | null
  desde_boot_id?: number | null
  desde_seq_no?: number | null
  hasta_boot_id?: number | null
  hasta_seq_no?: number | null
}

/** Muestras perdidas de una brecha (el backend actual y el anterior usan nombres distintos). */
export function perdidasDeBrecha(brecha: BrechaTelemetria): number {
  return brecha.perdidas ?? brecha.muestras_perdidas ?? 0
}

function msBrecha(brecha: BrechaTelemetria): number {
  for (const iso of [brecha.hasta, brecha.actualizada_en, brecha.registrada_en, brecha.desde]) {
    const ms = iso ? Date.parse(iso) : Number.NaN
    if (Number.isFinite(ms)) return ms
  }
  return Number.NEGATIVE_INFINITY
}

/**
 * Brechas de la más reciente a la más antigua. El backend ya las ordena así
 * (por registro, descendente); la demo y los backends anteriores las
 * entregaban al revés, y `at(-1)` mostraba la más antigua como la última.
 * Una brecha abierta va primero: es la que sigue ocurriendo.
 */
export function brechasRecientes(buffer: Pick<BufferLittleFS, 'brechas'> | null | undefined, limite?: number): BrechaTelemetria[] {
  const ordenadas = [...(buffer?.brechas ?? [])].sort(
    (a, b) => Number(Boolean(b.abierta)) - Number(Boolean(a.abierta)) || msBrecha(b) - msBrecha(a),
  )
  return limite === undefined ? ordenadas : ordenadas.slice(0, limite)
}

export interface SobreTelemetria {
  schema_version: string
  boot_id: string
  seq_no: number
  captured_at: string
  received_at: string
  time_quality: TimeQualityContrato
}

/** B-15: valores del contrato de payload v1.0 del firmware (`time_quality`). */
export type TimeQualityContrato = 'sntp_synced' | 'sntp_backfilled' | 'unsynced'

// HU-49: un cambio de configuración/instalación/calibración/responsable.
/** HU-49: grupo de un cambio de configuración (filtro del auditor). */
export const CATEGORIAS_HISTORIAL = ['instalacion', 'calibracion', 'responsable', 'intervalo', 'sensores', 'reemplazo', 'otro'] as const
export type CategoriaHistorial = (typeof CATEGORIAS_HISTORIAL)[number]

export interface HistorialConfiguracion {
  id: string
  device_id: string
  /** Puede llevar el origen: «intervalo_reporte_segundos (administrador)». */
  campo: string
  valor_anterior: string | null
  valor_nuevo: string | null
  actor_id: string | null
  created_at: string
  /** HU-49 esc. 2 (backends recientes): campo sin el origen y su categoría. */
  campo_base?: string | null
  origen?: string | null
  categoria?: CategoriaHistorial | string | null
  /** Desde cuándo y hasta cuándo estuvo vigente (null: sigue vigente). */
  vigente_desde?: string | null
  vigente_hasta?: string | null
  /** Quién hizo el cambio, ya resuelto por el backend. */
  actor_nombre?: string | null
}

/**
 * HU-13: aplica un cambio de conectividad recibido en tiempo real (evento SSE
 * `conectividad`) sobre una lista ya cargada, sin volver a consultar la API.
 */
export function aplicarCambioConectividad<T extends Dispositivo>(
  dispositivos: T[],
  cambio: { device_id: string; estado: 'online' | 'offline'; desde: string },
): T[] {
  return dispositivos.map((d) =>
    d.id === cambio.device_id
      ? { ...d, estado_conectividad: cambio.estado, conectividad_cambiada_en: cambio.desde }
      : d,
  )
}

export const MOTIVOS_BAJA = ['falla_hardware', 'mantenimiento', 'reemplazo', 'fin_de_servicio'] as const
export type MotivoBaja = (typeof MOTIVOS_BAJA)[number]

/** HU-30: vigencia del certificado de calibración, para el badge de estado. */
export type EstadoCalibracion = 'sin_registrar' | 'vigente' | 'proxima_a_vencer' | 'vencida'

export function estadoCalibracion(dispositivo: Dispositivo, hoy: Date = new Date()): EstadoCalibracion {
  if (!dispositivo.fecha_proxima_calibracion) return 'sin_registrar'
  const [anio, mes, dia] = dispositivo.fecha_proxima_calibracion.slice(0, 10).split('-').map(Number)
  const proxima = new Date(Date.UTC(anio, mes - 1, dia))
  if (!Number.isFinite(proxima.getTime()) || proxima.getUTCMonth() + 1 !== mes || proxima.getUTCDate() !== dia) return 'sin_registrar'
  const hoyUTC = Date.UTC(hoy.getFullYear(), hoy.getMonth(), hoy.getDate())
  const diasRestantes = Math.round((proxima.getTime() - hoyUTC) / (1000 * 60 * 60 * 24))
  if (diasRestantes < 0) return 'vencida'
  const margenAviso = Math.max(0, dispositivo.margen_aviso_calibracion_dias ?? 30)
  if (diasRestantes <= margenAviso) return 'proxima_a_vencer'
  return 'vigente'
}

/**
 * HU-30 esc. 3: instante (00:00 local del día siguiente a `fecha_proxima_calibracion`)
 * desde el que el certificado vigente ya no cubre las lecturas, o null si la
 * calibración no está vencida hoy. Solo se conoce el certificado actual: con
 * uno renovado no se puede afirmar nada de periodos anteriores, así que no se marca.
 */
export function inicioCalibracionVencida(dispositivo: Dispositivo, hoy: Date = new Date()): number | null {
  if (estadoCalibracion(dispositivo, hoy) !== 'vencida' || !dispositivo.fecha_proxima_calibracion) return null
  const [anio, mes, dia] = dispositivo.fecha_proxima_calibracion.slice(0, 10).split('-').map(Number)
  return new Date(anio, mes - 1, dia + 1).getTime()
}

/** HU-30 esc. 3: la lectura se capturó con el certificado de calibración ya vencido. */
export function capturadaConCalibracionVencida(timestamp: string, inicioVencida: number | null): boolean {
  if (inicioVencida === null) return false
  const ms = Date.parse(timestamp)
  return Number.isFinite(ms) && ms >= inicioVencida
}

/**
 * FE-006: mismo patrón que el backend (BE-017) y el firmware. Un identificador
 * fuera de él podría alterar las rutas de la API que lo interpolan.
 */
export const PATRON_DEVICE_ID = /^[A-Za-z0-9_-]{1,50}$/

/** Número finito no negativo de un `detalle` de estado_nodo, o undefined. */
function numeroDe(detalle: Record<string, unknown>, clave: string): number | undefined {
  const valor = detalle[clave]
  return typeof valor === 'number' && Number.isFinite(valor) && valor >= 0 ? valor : undefined
}

/**
 * HU-48 / A-4: aplica el último `estado_nodo` (SSE) sobre la lista de equipos:
 * registros pendientes en LittleFS y capacidad real, pérdidas por saturación
 * (brecha), intervalo de captura informado por el nodo y latido.
 */
export function aplicarEstadoNodo<T extends Dispositivo>(
  dispositivos: T[],
  estado: { device_id: string; timestamp: string; detalle: Record<string, unknown> | null },
): T[] {
  const detalle = estado.detalle ?? {}
  return dispositivos.map((d) => {
    if (d.id !== estado.device_id) return d
    const pendientes = numeroDe(detalle, 'pendientes')
    const capacidad = numeroDe(detalle, 'capacidad')
    const perdidas = numeroDe(detalle, 'perdidas_total')
    const intervalo = numeroDe(detalle, 'intervalo_s')
    const ocupacion = numeroDe(detalle, 'ocupacion_pct')
    const cuarentena = numeroDe(detalle, 'cuarentena')
    const previo = d.buffer_littlefs
    // HU-48 esc. 1: el firmware puede informar la hora del pendiente más
    // antiguo y del más nuevo. Con 0 pendientes (esc. 3) ya no hay rango.
    const sincronizado = pendientes === 0
    const desdeNodo = instanteDe(detalle, 'pendientes_desde')
    const hastaNodo = instanteDe(detalle, 'pendientes_hasta')
    const conRangoNodo = desdeNodo !== undefined && hastaNodo !== undefined
    return {
      ...d,
      ultimo_latido_en: estado.timestamp,
      intervalo_reporte_segundos: intervalo || d.intervalo_reporte_segundos,
      buffer_littlefs: {
        ...previo,
        pendientes: pendientes ?? previo?.pendientes ?? 0,
        limite: capacidad || previo?.limite || CAPACIDAD_BUFFER_LITTLEFS,
        ocupacion_pct: ocupacion ?? previo?.ocupacion_pct ?? null,
        desde: sincronizado ? null : (conRangoNodo ? desdeNodo : (previo?.desde ?? null)),
        hasta: sincronizado ? null : (conRangoNodo ? hastaNodo : (previo?.hasta ?? null)),
        rango_estimado: sincronizado || conRangoNodo ? false : previo?.rango_estimado,
        perdidas: perdidas ?? previo?.perdidas ?? 0,
        cuarentena: cuarentena ?? previo?.cuarentena ?? null,
        brechas: previo?.brechas,
        ultima_sincronizacion_en: sincronizado ? estado.timestamp : previo?.ultima_sincronizacion_en ?? null,
      },
    }
  })
}

/** Instante ISO válido de un `detalle` de estado_nodo, o undefined. */
function instanteDe(detalle: Record<string, unknown>, clave: string): string | undefined {
  const valor = detalle[clave]
  return typeof valor === 'string' && Number.isFinite(Date.parse(valor)) ? valor : undefined
}

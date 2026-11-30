import axios from 'axios'

import type { LecturaTermica } from '@/domain/entities/LecturaTermica'
import type { EstadoAlerta } from '@/domain/value-objects/EstadoAlerta'
import { apiClient, API_BASE_URL, getAccessToken } from '../api/apiClient'
import { normalizarFechasUtc } from '../api/fechasUtc'
import { EVENTO_SSE_DEMO } from '../demo/constantesDemo'
import { MODO_DEMO } from '../demo/modoDemo'

const SSE_URL = import.meta.env.VITE_SSE_URL ?? `${API_BASE_URL}/api/sse/lecturas`
// HU-32: reconexión con backoff exponencial (1 s → 2 s → 4 s … tope 30 s);
// vuelve a 1 s en cuanto la conexión se reabre.
export const REINTENTO_BASE_MS = 1000
export const REINTENTO_MAX_MS = 30_000
const INTERVALO_DEMO_MS = 8000

/**
 * HU-32 esc. 3: por qué el flujo no está abierto, cuando el backend lo dice.
 * `demasiados_flujos`: la cuenta ya tiene abiertos los flujos SSE que admite
 * (SSE_MAX_STREAMS_POR_USUARIO, 10 por defecto) y `POST /api/auth/sse-ticket`
 * respondió 429. No es una caída de red: «Reconectando…» sería engañoso.
 */
export type MotivoDesconexionSse = 'demasiados_flujos'
export const DETALLE_DEMASIADOS_FLUJOS = 'demasiados_flujos'
/** Espera ante un 429 sin `Retry-After` (el backend envía 15 s). */
export const REINTENTO_FLUJOS_MS = 15_000

/** HU-13: cambio de conectividad normalizado (ver `normalizarConectividad`). */
export interface CambioConectividad {
  device_id: string
  estado: 'online' | 'offline'
  desde: string
  boot_id: number | null
  origen: 'online' | 'lwt' | 'telemetria'
}

/**
 * FE-008: catálogo de eventos SSE que emite el backend (main.py /
 * lecturas_router.py / sse_router.py). Antes el cliente solo escuchaba
 * lecturas y un `conectividad` que el backend no emite: desconexiones del
 * nodo, alertas y avisos de buffer no llegaban en tiempo real.
 */
export const EVENTOS_LECTURA = ['lectura', 'fallo_sensor', 'inferencia_omitida'] as const
/**
 * D6 (HU-23 esc. 3 / HU-32): `alerta_actualizada` es el reconocimiento, la
 * atención o la rectificación hechos por una persona (quizá en otra sesión),
 * emitido por `alertas_router.py` tras el COMMIT. Llega a `onAlerta` para que
 * las listas y el contador «Alertas pendientes (N)» se relean sin esperar al
 * sondeo; no es una alerta nueva, así que no genera aviso.
 */
export const EVENTOS_ALERTA = ['alerta', 'episodio_actualizado', 'recuperacion', 'alerta_actualizada'] as const
/** Contrato v1.0 (`event_type`) y eventos heredados (`tipo_sse`). */
const EVENTOS_OFFLINE = ['lwt_offline', 'desconexion'] as const
const EVENTOS_ONLINE = ['online', 'reconexion'] as const
export const EVENTOS_AVISO_DISPOSITIVO = [
  'buffer_80', 'capacidad_buffer_alta',
  'buffer_saturado', 'saturacion_buffer',
  'registros_en_cuarentena',
  'wifi_reconexion_prolongada', 'reconexion_prolongada',
  'conmutacion_respaldo', 'suministro_restablecido',
  'respaldo_autonomia_critica', 'respaldo_bajo',
  'credencial_rotada', 'puerta', 'arranque', 'firmware_actualizado',
  // IOT-002: auditoría de la consola de aprovisionamiento del nodo.
  'config_modificada', 'reinicio_manual', 'consola_desbloqueada', 'consola_desbloqueo_fallido',
  // IOT-004: resultado de una actualización OTA informado por el propio nodo.
  'ota_confirmada', 'ota_rechazada', 'ota_fallida', 'ota_revertida',
] as const

/** HU-54: apertura y cierre del incidente SIN_DATOS persistente. HU-44: los
 * de la retención por compromiso. */
export const EVENTOS_INCIDENTE = [
  'sin_datos', 'sin_datos_resuelto',
  'monitoreo_suspendido', 'monitoreo_suspendido_resuelto',
  'excursion_no_verificada', 'excursion_no_verificada_resuelto',
  'sensor_fault', 'sensor_fault_resuelto',
  'colision_clave', 'colision_clave_resuelto',
] as const

/** HU-44: resultado de la prueba de posesión del token nuevo. No es un
 * incidente: `motivo` es `verificada`, `firma_invalida` (el nodo firmó con el
 * token anterior: la consola no se cambió), `nonce_desconocido`, etc. */
export interface ResultadoPruebaPosesion {
  device_id: string
  verificada: boolean
  motivo: string
}

export type TipoEventoAlerta = (typeof EVENTOS_ALERTA)[number]
export type TipoAvisoDispositivo = (typeof EVENTOS_AVISO_DISPOSITIVO)[number]

/**
 * `alerta`, `episodio_actualizado` y `recuperacion`: el payload es la LECTURA
 * que abrió, actualizó o cerró el episodio (`LecturaResponse` del backend). Su
 * `id` es el de la lectura, no el de la alerta (el episodio viaja en
 * `episodio_alerta`), así que no se declara: casar alertas por `id` aquí sería
 * un error silencioso.
 */
export interface EventoAlertaLectura {
  tipo: Exclude<TipoEventoAlerta, 'alerta_actualizada'>
  device_id: string
  temperatura_interna?: number | null
  timestamp?: string
}

export type CambioAlertaRemoto = 'reconocimiento' | 'atencion' | 'rectificacion'

/**
 * D6: `alerta_actualizada` (`evento_alerta_actualizada` del backend). Aquí
 * `id` SÍ es el de la alerta; `actor_id` es el UUID de quien la cambió (sin
 * nombre ni texto libre: eso se lee por la API con su RBAC).
 */
export interface EventoAlertaActualizada {
  tipo: 'alerta_actualizada'
  id: string
  device_id: string
  estado: EstadoAlerta
  cambio: CambioAlertaRemoto
  actor_id: string
  timestamp: string
}

/** Unión discriminada por `tipo`: estrechar antes de leer `id` o `estado`. */
export type EventoAlerta = EventoAlertaLectura | EventoAlertaActualizada

export interface AvisoDispositivo {
  tipo: TipoAvisoDispositivo
  device_id: string
  timestamp: string
  detalle: Record<string, unknown> | null
}

/**
 * HU-48 / A-5: `estado_nodo` que el nodo publica cada 5 min (contrato v1.0):
 * pendientes en LittleFS, capacidad, pérdidas, RSSI, intervalo de captura…
 */
export interface EstadoNodo {
  device_id: string
  timestamp: string
  boot_id: number | null
  detalle: Record<string, unknown> | null
}

/** HU-54: incidente SIN_DATOS (forma de CambioIncidente.como_evento_sse del backend). */
export interface EventoIncidenteOperativo {
  tipo: (typeof EVENTOS_INCIDENTE)[number]
  id: string
  device_id: string
  estado: 'activo' | 'resuelto'
  detectado_en: string
  ultimo_reporte_en: string | null
  umbral_silencio_segundos: number
  recuperado_en: string | null
  /** HU-44: lectura de la excursión no verificada (temperatura, captura). */
  detalle?: { temperatura_interna?: number | null; captured_at?: string | null } | null
}

export interface OyentesTiempoReal {
  onLectura?: (lectura: LecturaTermica) => void
  onConectividad?: (cambio: CambioConectividad) => void
  onAlerta?: (evento: EventoAlerta) => void
  onAvisoDispositivo?: (aviso: AvisoDispositivo) => void
  onEstadoNodo?: (estado: EstadoNodo) => void
  onIncidenteOperativo?: (evento: EventoIncidenteOperativo) => void
  onPruebaPosesion?: (resultado: ResultadoPruebaPosesion) => void
  /** `motivo` solo llega con `conectado = false` y una causa conocida (HU-32 esc. 3). */
  onEstado?: (conectado: boolean, motivo?: MotivoDesconexionSse) => void
}

/** Eventos de dispositivo del backend: `{device_id, timestamp, boot_id?}`. */
export function normalizarConectividad(
  datos: { device_id: string; timestamp?: string; boot_id?: number | null },
  estado: 'online' | 'offline',
): CambioConectividad {
  return {
    device_id: datos.device_id,
    estado,
    desde: datos.timestamp ?? new Date().toISOString(),
    boot_id: datos.boot_id ?? null,
    origen: estado === 'offline' ? 'lwt' : 'online',
  }
}

function datosDe(event: MessageEvent): Record<string, unknown> | null {
  try {
    const datos: unknown = normalizarFechasUtc(JSON.parse(event.data))
    return datos && typeof datos === 'object' ? (datos as Record<string, unknown>) : null
  } catch {
    // Mensaje keep-alive o malformado: se ignora.
    return null
  }
}

const oyentes = new Set<OyentesTiempoReal>()
let cerrarConexion: (() => void) | null = null
let ultimoEstado: boolean | null = null
let ultimoMotivo: MotivoDesconexionSse | undefined

function avisarEstado(conectado: boolean, motivo?: MotivoDesconexionSse) {
  ultimoEstado = conectado
  ultimoMotivo = conectado ? undefined : motivo
  oyentes.forEach((o) => o.onEstado?.(conectado, ultimoMotivo))
}

/**
 * HU-32 esc. 3: el 429 `demasiados_flujos` del ticket. Devuelve la espera
 * pedida por el backend (`Retry-After`, en segundos) o null si el error es otro.
 */
export function esperaPorDemasiadosFlujos(error: unknown): number | null {
  if (!axios.isAxiosError(error) || error.response?.status !== 429) return null
  const detalle = (error.response.data as { detail?: unknown } | undefined)?.detail
  if (detalle !== DETALLE_DEMASIADOS_FLUJOS) return null
  const cabeceras = error.response.headers as Record<string, unknown> | { get?: (n: string) => unknown } | undefined
  const crudo =
    cabeceras && typeof (cabeceras as { get?: unknown }).get === 'function'
      ? (cabeceras as { get: (n: string) => unknown }).get('retry-after')
      : (cabeceras as Record<string, unknown> | undefined)?.['retry-after']
  const segundos = Number(crudo)
  return Number.isFinite(segundos) && segundos > 0 ? Math.min(segundos * 1000, REINTENTO_MAX_MS * 4) : REINTENTO_FLUJOS_MS
}

/**
 * Stream simulado para el modo demo: emite una lectura nueva cada pocos
 * segundos. FE-009: los datos demo se cargan bajo demanda (import dinámico)
 * para que no formen parte del build contra el backend.
 */
function simularStream(): () => void {
  const conexion = setTimeout(() => avisarEstado(true), 700)
  const emisor = setInterval(() => {
    void import('../demo/datosDemo').then(({ generarLecturaEnVivo, puedeTransmitirLecturaDemo }) => {
      if (!puedeTransmitirLecturaDemo()) return
      const lectura = generarLecturaEnVivo()
      oyentes.forEach((o) => o.onLectura?.(lectura))
    })
  }, INTERVALO_DEMO_MS)
  // Eventos que el adaptador demo publica tras una escritura simulada (p. ej.
  // «Simular excursión crítica»): llegan a los oyentes como llegarían por SSE.
  const reenviar = (evento: Event) => {
    const { lectura, alerta } = (evento as CustomEvent<{ lectura?: LecturaTermica; alerta?: { device_id: string; created_at: string | null } }>).detail ?? {}
    if (lectura) oyentes.forEach((o) => o.onLectura?.(lectura))
    if (alerta) {
      const datos: EventoAlerta = {
        tipo: 'alerta',
        device_id: alerta.device_id,
        temperatura_interna: lectura?.temperatura_interna ?? null,
        timestamp: alerta.created_at ?? new Date().toISOString(),
      }
      oyentes.forEach((o) => o.onAlerta?.(datos))
    }
  }
  window.addEventListener(EVENTO_SSE_DEMO, reenviar)
  return () => {
    clearTimeout(conexion)
    clearInterval(emisor)
    window.removeEventListener(EVENTO_SSE_DEMO, reenviar)
  }
}

/**
 * Conexión SSE real (RF-11). El stream está autenticado: EventSource no puede
 * enviar el header Authorization, así que primero se solicita un ticket
 * efímero (JWT de audiencia exclusiva SSE, vida de segundos) y se pasa como
 * query param. Si la conexión cae o el ticket expira, se reintenta con ticket
 * nuevo.
 */
function abrirConexion(): () => void {
  let source: EventSource | null = null
  let temporizador: ReturnType<typeof setTimeout> | null = null
  let cancelado = false
  let espera = REINTENTO_BASE_MS

  const reintentar = (minimo = 0) => {
    if (cancelado) return
    temporizador = setTimeout(conectar, Math.max(espera, minimo))
    espera = Math.min(espera * 2, REINTENTO_MAX_MS)
  }

  const conectar = () => {
    if (cancelado || !getAccessToken()) return

    apiClient
      .post<{ ticket: string }>('/api/auth/sse-ticket')
      .then(({ data }) => {
        if (cancelado) return
        source = new EventSource(`${SSE_URL}?ticket=${encodeURIComponent(data.ticket)}`)

        source.onopen = () => {
          espera = REINTENTO_BASE_MS
          avisarEstado(true)
        }
        source.onerror = () => {
          // Ticket expirado o red caída: cerramos y reconectamos con ticket fresco.
          avisarEstado(false)
          source?.close()
          source = null
          reintentar()
        }
        const fuente = source
        const escuchar = (tipo: string, manejar: (datos: Record<string, unknown>) => void) =>
          fuente.addEventListener(tipo, (event: MessageEvent) => {
            const datos = datosDe(event)
            if (datos) manejar(datos)
          })
        const conectividad = (cambio: CambioConectividad) => oyentes.forEach((o) => o.onConectividad?.(cambio))

        for (const tipo of EVENTOS_LECTURA) {
          escuchar(tipo, (datos) => oyentes.forEach((o) => o.onLectura?.(datos as unknown as LecturaTermica)))
        }
        for (const tipo of EVENTOS_ALERTA) {
          escuchar(tipo, (datos) =>
            oyentes.forEach((o) => o.onAlerta?.({ ...datos, tipo } as unknown as EventoAlerta)),
          )
        }
        for (const tipo of EVENTOS_OFFLINE) {
          escuchar(tipo, (datos) => conectividad(normalizarConectividad(datos as { device_id: string }, 'offline')))
        }
        for (const tipo of EVENTOS_ONLINE) {
          escuchar(tipo, (datos) => conectividad(normalizarConectividad(datos as { device_id: string }, 'online')))
        }
        // Forma ya normalizada (HU-13), por si el backend la emite.
        escuchar('conectividad', (datos) => conectividad(datos as unknown as CambioConectividad))
        for (const tipo of EVENTOS_AVISO_DISPOSITIVO) {
          escuchar(tipo, (datos) =>
            oyentes.forEach((o) =>
              o.onAvisoDispositivo?.({
                tipo,
                device_id: String(datos.device_id ?? ''),
                timestamp: String(datos.timestamp ?? new Date().toISOString()),
                detalle: (datos.detalle as Record<string, unknown> | null) ?? null,
              }),
            ),
          )
        }
        // A-5: antes `estado_nodo` llegaba por SSE y nadie lo escuchaba.
        escuchar('estado_nodo', (datos) =>
          oyentes.forEach((o) =>
            o.onEstadoNodo?.({
              device_id: String(datos.device_id ?? ''),
              timestamp: String(datos.timestamp ?? new Date().toISOString()),
              boot_id: typeof datos.boot_id === 'number' ? datos.boot_id : null,
              detalle: (datos.detalle as Record<string, unknown> | null) ?? null,
            }),
          ),
        )
        for (const tipo of EVENTOS_INCIDENTE) {
          escuchar(tipo, (datos) =>
            oyentes.forEach((o) =>
              o.onIncidenteOperativo?.({ ...(datos as unknown as Omit<EventoIncidenteOperativo, 'tipo'>), tipo }),
            ),
          )
        }
        escuchar('prueba_posesion', (datos) =>
          oyentes.forEach((o) =>
            o.onPruebaPosesion?.({
              device_id: String(datos.device_id ?? ''),
              verificada: datos.verificada === true,
              motivo: String(datos.motivo ?? ''),
            }),
          ),
        )
        // BE-010: la sesión que abrió el stream ya no vale. Se cierra y se pide
        // ticket de inmediato: el 401 activa el cierre de sesión global.
        fuente.addEventListener('sesion_expirada', () => {
          avisarEstado(false)
          fuente.close()
          source = null
          espera = REINTENTO_BASE_MS
          if (!cancelado) conectar()
        })
      })
      .catch((error: unknown) => {
        // HU-32 esc. 3: con la cuenta en su tope de flujos, el backend dice
        // cuánto esperar. Se sigue intentando (al cerrar otra pestaña, esta
        // entra sola), pero la pantalla nombra la causa en vez de «Reconectando…».
        const esperaFlujos = esperaPorDemasiadosFlujos(error)
        avisarEstado(false, esperaFlujos === null ? undefined : 'demasiados_flujos')
        reintentar(esperaFlujos ?? 0)
      })
  }

  conectar()

  return () => {
    cancelado = true
    if (temporizador) clearTimeout(temporizador)
    source?.close()
  }
}

/**
 * Suscripción al tiempo real del backend. Todas las pantallas comparten UNA
 * conexión SSE (un solo ticket y un solo stream por pestaña): se abre con el
 * primer oyente y se cierra con el último. Devuelve la función de limpieza.
 */
export function suscribirseTiempoReal(nuevos: OyentesTiempoReal): () => void {
  const propio = { ...nuevos }
  oyentes.add(propio)
  if (cerrarConexion === null) {
    cerrarConexion = MODO_DEMO ? simularStream() : abrirConexion()
  } else if (ultimoEstado !== null) {
    propio.onEstado?.(ultimoEstado, ultimoMotivo)
  }
  return () => {
    oyentes.delete(propio)
    if (oyentes.size === 0 && cerrarConexion !== null) {
      cerrarConexion()
      cerrarConexion = null
      ultimoEstado = null
      ultimoMotivo = undefined
    }
  }
}

/**
 * Flujo de lecturas térmicas en tiempo real (RF-11). `onAvisoDispositivo`
 * (HU-35 esc. 1) recibe además los avisos del nodo, como el cambio de puerta.
 */
export function suscribirseLecturas(
  onLectura: (lectura: LecturaTermica) => void,
  onEstado?: (conectado: boolean, motivo?: MotivoDesconexionSse) => void,
  onAvisoDispositivo?: (aviso: AvisoDispositivo) => void,
): () => void {
  return suscribirseTiempoReal({ onLectura, onEstado, onAvisoDispositivo })
}

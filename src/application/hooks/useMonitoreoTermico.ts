import { useCallback, useEffect, useRef, useState } from 'react'

import type { LecturaTermica } from '@/domain/entities/LecturaTermica'
import type { PeriodoCurva } from '@/domain/value-objects/PeriodoCurva'
import { apiClient } from '@/infrastructure/api/apiClient'
import { suscribirseLecturas, type AvisoDispositivo, type MotivoDesconexionSse } from '@/infrastructure/sse/sseClient'

// HU-31 criterio 4: ventana por defecto de 24 horas para la curva térmica del
// dashboard (antes era un conteo fijo de las últimas 60 lecturas, sin
// relación con el tiempo real transcurrido).
export const VENTANA_HORAS_POR_DEFECTO = 24

// Techo defensivo de memoria: a 10 s/lectura (intervalo vigente desde el
// 14/11/2026), 24 h son 8 640 puntos por dispositivo; el techo deja margen
// para que la vista de 24 h no se corte. Sin él, un rango ampliado a semanas
// podría acumular sin fin en el navegador.
export const MAX_LECTURAS_EN_MEMORIA = 10_000

/**
 * HU-32 esc. 3: margen hacia atrás al pedir el tramo perdido en un corte del
 * SSE. El flujo entrega en orden de ingesta, no de captura: sin filtro de
 * equipo, con relojes de nodos desfasados o con una lectura reanclada (HU-07),
 * lo emitido durante el corte puede ser anterior a la última lectura vista.
 * El solapamiento se descarta por `id`. A 10 s/lectura son ~30 filas de más
 * por equipo.
 */
export const MARGEN_RECUPERACION_MS = 5 * 60 * 1000

/**
 * HU-31: cuántas lecturas trajo el historial y cuántas hay en la ventana
 * (`X-Total-Count`). Si `total` supera a `recibidas`, lo crudo no cubre el
 * periodo: la interfaz lo avisa. `total` es null con backends que no envían
 * la cabecera.
 */
export interface CoberturaHistorial {
  recibidas: number
  total: number | null
}

/**
 * HU-35 esc. 1: último cambio de puerta que el nodo publicó como evento
 * (`puerta`, con su `occurred_at`). Llega al instante, sin esperar la próxima
 * lectura (hasta 30 s después). Solo cuenta si es posterior a la última lectura.
 */
export interface PuertaEnVivo {
  device_id: string
  abierta: boolean
  /** Instante del cambio (ISO-8601). */
  desde: string
}

/** El aviso SSE `puerta` como cambio de puerta, o null si no lo es. */
export function puertaDesdeAviso(aviso: AvisoDispositivo): PuertaEnVivo | null {
  const abierta = aviso.detalle?.door_open
  if (aviso.tipo !== 'puerta' || typeof abierta !== 'boolean' || Number.isNaN(Date.parse(aviso.timestamp))) return null
  return { device_id: aviso.device_id, abierta, desde: aviso.timestamp }
}

interface MonitoreoTermico {
  ultima: LecturaTermica | null
  /** HU-35 esc. 1: cambio de puerta en vivo (ver `PuertaEnVivo`). */
  puertaEnVivo?: PuertaEnVivo | null
  serie: LecturaTermica[]
  sseConectado: boolean
  /** HU-32 esc. 3: causa conocida del corte (p. ej. demasiadas pestañas abiertas). */
  motivoDesconexion: MotivoDesconexionSse | null
  estadoHistorial: 'cargando' | 'completo' | 'error'
  reintentar: () => void
  cobertura: CoberturaHistorial | null
}

/** Valor entero no negativo de `X-Total-Count`, o null si no llegó. */
export function totalDeCabecera(cabeceras: unknown): number | null {
  const crudo =
    cabeceras && typeof (cabeceras as { get?: unknown }).get === 'function'
      ? (cabeceras as { get: (nombre: string) => unknown }).get('x-total-count')
      : (cabeceras as Record<string, unknown> | undefined)?.['x-total-count']
  const valor = typeof crudo === 'number' ? crudo : typeof crudo === 'string' && crudo.trim() !== '' ? Number(crudo) : Number.NaN
  return Number.isInteger(valor) && valor >= 0 ? valor : null
}

/** Identidad de una lectura para no repetirla (sin `id`, equipo e instante). */
function claveLectura(lectura: LecturaTermica): string {
  return lectura.id ?? `${lectura.device_id}|${lectura.timestamp}`
}

/**
 * Combina lo ya mostrado con lecturas traídas del servidor (historial o tramo
 * recuperado tras una reconexión), sin repetir por `id`, en orden cronológico
 * ascendente y dentro de la ventana. Repetida, manda la versión del servidor:
 * puede haber cambiado desde que llegó por SSE (HU-07: lectura sin hora ya
 * reanclada).
 */
function combinarConServidor(previa: LecturaTermica[], delServidor: LecturaTermica[], desdeMs: number, hastaMs = Number.POSITIVE_INFINITY): LecturaTermica[] {
  const porLectura = new Map<string, LecturaTermica>()
  const dentro = (lectura: LecturaTermica) => {
    const ms = new Date(lectura.timestamp).getTime()
    return ms >= desdeMs && ms <= hastaMs
  }
  for (const lectura of previa) {
    if (dentro(lectura)) porLectura.set(claveLectura(lectura), lectura)
  }
  for (const lectura of delServidor) {
    if (dentro(lectura)) porLectura.set(claveLectura(lectura), lectura)
  }
  // Lo ya mostrado no es siempre posterior a lo traído: al ampliar la ventana
  // (24 h → 7 d), al reintentar o al recuperar un corte, el servidor trae
  // lecturas más antiguas y también más nuevas que lo previo. Sin ordenar, las
  // nuevas quedaban antes y «Lecturas recientes» mostraba lo viejo.
  return [...porLectura.values()]
    .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))
    .slice(-MAX_LECTURAS_EN_MEMORIA)
}

/** La más reciente de `lecturas` si supera a `previa` (o es la misma lectura actualizada). */
function masRecienteQue(previa: LecturaTermica | null, lecturas: LecturaTermica[]): LecturaTermica | null {
  const reciente = lecturas.reduce<LecturaTermica | null>((r, lectura) => (!r || lectura.timestamp > r.timestamp ? lectura : r), null)
  if (!reciente) return previa
  return !previa ||
    reciente.timestamp > previa.timestamp ||
    (reciente.timestamp === previa.timestamp && claveLectura(reciente) === claveLectura(previa))
    ? reciente
    : previa
}

/**
 * Carga historial para la ventana activa y conserva última lectura en vivo al
 * cambiarla. La serie se mantiene en orden cronológico ascendente.
 *
 * Con `deviceId`, historial y flujo SSE se limitan a ese nodo: sin filtro, con
 * dos o más refrigeradores la curva intercalaba lecturas de equipos distintos
 * y "temperatura actual" mostraba la del último que reportó, fuera cual fuera.
 *
 * HU-31 esc. 4: con `periodo` (fechas del panel de filtros, HU-36) la serie es
 * la de ese periodo (`desde`/`hasta` en el historial). La lectura en vivo
 * sigue actualizando `ultima`, pero solo entra en la serie si cae dentro.
 */
export function useMonitoreoTermico(
  horasVentana: number = VENTANA_HORAS_POR_DEFECTO,
  deviceId: string | null = null,
  periodo: PeriodoCurva | null = null,
): MonitoreoTermico {
  const periodoDesde = periodo?.desde ?? null
  const periodoHasta = periodo?.hasta ?? null
  const [serie, setSerie] = useState<LecturaTermica[]>([])
  const [ultima, setUltima] = useState<LecturaTermica | null>(null)
  const [sseConectado, setSseConectado] = useState(false)
  const [motivoDesconexion, setMotivoDesconexion] = useState<MotivoDesconexionSse | null>(null)
  const [estadoHistorial, setEstadoHistorial] = useState<MonitoreoTermico['estadoHistorial']>('cargando')
  const [intento, setIntento] = useState(0)
  const [cobertura, setCobertura] = useState<CoberturaHistorial | null>(null)
  const [puertaEnVivo, setPuertaEnVivo] = useState<PuertaEnVivo | null>(null)
  const reintentar = useCallback(() => setIntento((actual) => actual + 1), [])
  const deviceAnterior = useRef<string | null>(deviceId)

  useEffect(() => {
    let activo = true
    // Mantiene visible la ventana anterior mientras llega la nueva respuesta.
    // Vaciarla aquí desmontaba el panel de monitoreo y producía un destello.
    setEstadoHistorial('cargando')
    // Al cambiar de equipo, lo mostrado pertenece a otro refrigerador.
    if (deviceAnterior.current !== deviceId) {
      deviceAnterior.current = deviceId
      setSerie([])
      setUltima(null)
      setCobertura(null)
      setPuertaEnVivo(null)
    }

    const desde = periodoDesde ?? new Date(Date.now() - horasVentana * 60 * 60 * 1000).toISOString()
    const desdeMs = new Date(desde).getTime()
    const hastaMs = periodoHasta !== null ? new Date(periodoHasta).getTime() : Number.POSITIVE_INFINITY
    const filtroEquipo = deviceId ? { device_id: deviceId } : {}
    const filtroHasta = periodoHasta !== null ? { hasta: periodoHasta } : {}

    // HU-32 esc. 3: instante de la lectura más reciente vista en esta
    // suscripción. Tras un corte del flujo (cola llena en el backend o caída
    // de red) el SSE no reenvía lo emitido mientras tanto; al reconectar se
    // pide el tramo desde aquí.
    let ultimaVista: string | null = null
    const registrarVista = (lecturas: LecturaTermica[]) => {
      for (const lectura of lecturas) {
        if (ultimaVista === null || lectura.timestamp > ultimaVista) ultimaVista = lectura.timestamp
      }
    }
    // Historial y flujo arrancan en paralelo: lo ingerido entre la consulta
    // del historial y la apertura del SSE no llega por ninguno. Por eso toda
    // apertura (también la primera) pide el tramo, pero solo con el historial
    // ya resuelto; si abre antes, la petición espera a que llegue.
    let historialResuelto = false
    let tramoPendiente = false

    const recuperarTramoPerdido = () => {
      // Desde la última vista menos el margen (lo repetido se descarta por
      // `id`) o, sin ninguna o si cae antes, desde el inicio de la ventana.
      const desdeTramoMs = ultimaVista !== null ? Date.parse(ultimaVista) - MARGEN_RECUPERACION_MS : Number.NaN
      const desdeTramo = desdeTramoMs > desdeMs ? new Date(desdeTramoMs).toISOString() : desde
      // Periodo ya cerrado antes del tramo perdido: no hay nada que recuperar para la curva.
      if (Date.parse(desdeTramo) > hastaMs) return
      apiClient
        .get<LecturaTermica[]>('/api/lecturas', {
          params: { desde: desdeTramo, limite: MAX_LECTURAS_EN_MEMORIA, ...filtroEquipo, ...filtroHasta },
        })
        .then(({ data, headers }) => {
          if (!activo) return
          setSerie((previa) => combinarConServidor(previa, data, desdeMs, hastaMs))
          setUltima((previa) => masRecienteQue(previa, data))
          registrarVista(data)
          // Pedido desde el inicio de la ventana es la misma consulta que el
          // historial: si este había fallado, ya está cubierto.
          if (desdeTramo === desde) {
            setCobertura({ recibidas: data.length, total: totalDeCabecera(headers) })
            setEstadoHistorial('completo')
          }
        })
        // Si falla, la curva conserva el hueco; el siguiente corte lo reintenta.
        .catch(() => {})
    }

    apiClient
      .get<LecturaTermica[]>('/api/lecturas', {
        params: { desde, limite: MAX_LECTURAS_EN_MEMORIA, ...filtroEquipo, ...filtroHasta },
      })
      .then(({ data, headers }) => {
        if (!activo) return
        setCobertura({ recibidas: data.length, total: totalDeCabecera(headers) })
        // El historial no puede sobrescribir la serie: la suscripción SSE se
        // abre en el mismo efecto y no hay garantía de qué responde antes. Si
        // una lectura en vivo llegaba mientras el GET seguía en vuelo, este
        // `set` la borraba —y con una excursión térmica en marcha, esa es
        // justo la lectura que no puede perderse—. Se combina el historial con
        // lo ya recibido, sin repetir por `id`.
        setSerie((previa) => combinarConServidor(previa, data, desdeMs, hastaMs))
        setUltima((previa) => masRecienteQue(previa, data))
        registrarVista(data)
        setEstadoHistorial('completo')
      })
      .catch(() => {
        if (activo) setEstadoHistorial('error')
      })
      .finally(() => {
        if (!activo) return
        historialResuelto = true
        if (tramoPendiente) {
          tramoPendiente = false
          recuperarTramoPerdido()
        }
      })

    const cerrar = suscribirseLecturas(
      (lectura) => {
        if (deviceId && lectura.device_id !== deviceId) return
        registrarVista([lectura])
        setUltima((previa) => !previa || lectura.timestamp > previa.timestamp ? lectura : previa)
        const capturadaMs = new Date(lectura.timestamp).getTime()
        if (capturadaMs < desdeMs || capturadaMs > hastaMs) return
        setSerie((previa) => {
          if (previa.some((actual) => actual.id === lectura.id)) return previa
          return [...previa, lectura].slice(-MAX_LECTURAS_EN_MEMORIA)
        })
      },
      (conectado, motivo) => {
        setSseConectado(conectado)
        setMotivoDesconexion(conectado ? null : (motivo ?? null))
        if (!conectado) return
        if (historialResuelto) recuperarTramoPerdido()
        else tramoPendiente = true
      },
      (aviso) => {
        const cambio = puertaDesdeAviso(aviso)
        if (!cambio || (deviceId && cambio.device_id !== deviceId)) return
        // Un evento repetido tras una reconexión (más antiguo) no pisa uno nuevo.
        setPuertaEnVivo((previa) => (!previa || Date.parse(cambio.desde) > Date.parse(previa.desde) ? cambio : previa))
      },
    )

    return () => {
      activo = false
      cerrar()
    }
  }, [horasVentana, deviceId, periodoDesde, periodoHasta, intento])

  return { ultima, serie, sseConectado, motivoDesconexion, estadoHistorial, reintentar, cobertura, puertaEnVivo }
}

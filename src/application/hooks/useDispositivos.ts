import { useCallback, useEffect, useState } from 'react'
import axios from 'axios'

import {
  aplicarCambioConectividad,
  type CausaRotacion,
  type CredencialRotada,
  type ResultadoBajaBroker,
  type RevocacionCredencial,
  type Dispositivo,
  type DispositivoAlta,
  type HistorialConfiguracion,
} from '@/domain/entities/Dispositivo'
import { apiClient } from '@/infrastructure/api/apiClient'
import { suscribirseTiempoReal } from '@/infrastructure/sse/sseClient'
import { rutaApi } from '@/lib/rutaApi'
import { cuerpoCalibracion } from './useCalibracion'

/**
 * HU-54 esc. 4: campos que `GET /api/dispositivos` (DispositivoResponse) no
 * trae y que sí calcula `GET /api/dispositivos/estado-operativo`. Sin ellos un
 * equipo en SIN_DATOS se veía «Normal» en la lista y no se contaba.
 */
const CAMPOS_ESTADO_OPERATIVO = [
  'estado_operativo',
  'ultimo_reporte_en',
  'umbral_sin_datos_segundos',
  'incidencias_operativas',
  'sensores',
  'buffer_littlefs',
  'umbral_puerta_abierta_segundos',
] as const satisfies readonly (keyof Dispositivo)[]

/** Añade a cada ficha su estado operativo (solo los equipos activos lo tienen). */
export function combinarEstadoOperativo(fichas: Dispositivo[], estados: readonly Dispositivo[]): Dispositivo[] {
  const porId = new Map(estados.map((estado) => [estado.id, estado]))
  return fichas.map((ficha) => {
    const estado = porId.get(ficha.id)
    if (!estado) return ficha
    const extra: Partial<Dispositivo> = {}
    for (const campo of CAMPOS_ESTADO_OPERATIVO) {
      if (estado[campo] !== undefined) Object.assign(extra, { [campo]: estado[campo] })
    }
    return { ...ficha, ...extra }
  })
}

export function useDispositivos() {
  const [dispositivos, setDispositivos] = useState<Dispositivo[]>([])
  const [cargando, setCargando] = useState(true)
  const [errorCarga, setErrorCarga] = useState(false)

  const consultar = useCallback(async () => {
    setCargando(true)
    setErrorCarga(false)
    try {
      // HU-54 esc. 4: el estado operativo es el mismo que usa el dashboard. Si
      // no responde (backend anterior, caída puntual), la lista se muestra con
      // la ficha sola, como antes.
      const [{ data }, estados] = await Promise.all([
        apiClient.get<Dispositivo[]>('/api/dispositivos'),
        apiClient
          .get<Dispositivo[]>('/api/dispositivos/estado-operativo', { params: { todos: true } })
          .then(({ data: lista }) => (Array.isArray(lista) ? lista : []))
          .catch(() => [] as Dispositivo[]),
      ])
      setDispositivos(combinarEstadoOperativo(data, estados))
    } catch {
      // No se relanza: quien refresca tras una operación ya hecha no debe
      // perder su resultado por un fallo de la recarga.
      setErrorCarga(true)
    } finally {
      setCargando(false)
    }
  }, [])

  useEffect(() => {
    void consultar()
  }, [consultar])

  // HU-13: conectividad en vivo también en la gestión de dispositivos.
  // HU-44: la retención por compromiso cambia con incidentes y con la prueba
  // de posesión; sin refrescar, «Telemetría retenida» seguiría visible.
  useEffect(
    () =>
      suscribirseTiempoReal({
        onConectividad: (cambio) => setDispositivos((previos) => aplicarCambioConectividad(previos, cambio)),
        onIncidenteOperativo: () => void consultar(),
        onPruebaPosesion: () => void consultar(),
      }),
    [consultar],
  )

  const darDeBaja = useCallback(
    async (
      deviceId: string,
      motivo: string,
      descripcion: string | undefined,
      deviceIdReemplazo: string | undefined,
    ): Promise<{ estado: 'ok'; broker: ResultadoBajaBroker | null } | 'no_encontrado' | 'error'> => {
      try {
        const { data } = await apiClient.post<ResultadoBajaBroker | undefined>(rutaApi`/api/dispositivos/${deviceId}/baja`, {
          motivo,
          descripcion: descripcion || undefined,
          device_id_reemplazo: deviceIdReemplazo || undefined,
        })
        await consultar()
        // HU-44 esc. 3: qué hizo el broker con la credencial y la sesión del equipo.
        return { estado: 'ok', broker: data && typeof data === 'object' ? data : null }
      } catch (error) {
        if (axios.isAxiosError(error) && error.response?.status === 404) return 'no_encontrado'
        return 'error'
      }
    },
    [consultar],
  )

  // HU-30: certificado de calibración del sensor. B-12: contrato de
  // HU-30: CalibracionRequest con la fecha del certificado y el margen de aviso.
  const registrarCalibracion = useCallback(
    async (
      deviceId: string,
      fechaCalibracion: string,
      numeroCertificado: string,
      observaciones: string | undefined,
      fechaVencimiento: string,
      margenAvisoDias: number,
    ): Promise<'ok' | 'error'> => {
      try {
        await apiClient.patch(rutaApi`/api/dispositivos/${deviceId}/calibracion`, cuerpoCalibracion(
          fechaCalibracion, numeroCertificado, observaciones, fechaVencimiento, margenAvisoDias,
        ))
        await consultar()
        return 'ok'
      } catch {
        return 'error'
      }
    },
    [consultar],
  )

  // HU-51: ubicación y metadatos de instalación del sensor. El PATCH del
  // backend conserva los campos que no se envían; un campo vaciado en el
  // formulario se envía como `null` para que de verdad se borre.
  // HU-51 esc. 2: `responsable_instalacion` es opcional y aditivo. Se envía
  // solo si se escribió (o `null` para borrar uno ya registrado): un backend
  // anterior rechaza con 422 un campo que no conoce, y sin él registra como
  // responsable al usuario que guarda (instalado_por).
  const actualizarInstalacion = useCallback(
    async (
      deviceId: string,
      ubicacion: string | undefined,
      fechaInstalacion: string | undefined,
      observaciones: string | undefined,
      responsableInstalacion?: string | null,
    ): Promise<'ok' | 'error'> => {
      const responsable = responsableInstalacion === null ? null : responsableInstalacion?.trim() || undefined
      try {
        await apiClient.patch(rutaApi`/api/dispositivos/${deviceId}/instalacion`, {
          ubicacion: ubicacion || null,
          fecha_instalacion: fechaInstalacion || null,
          observaciones: observaciones || null,
          ...(responsable !== undefined ? { responsable_instalacion: responsable } : {}),
        })
        await consultar()
        return 'ok'
      } catch {
        return 'error'
      }
    },
    [consultar],
  )

  // HU-53/HU-54: responsable registrado (destinatario de avisos).
  const actualizarResponsable = useCallback(
    async (
      deviceId: string,
      nombre: string | undefined,
      email: string | undefined,
      telefono: string | undefined,
    ): Promise<'ok' | 'error'> => {
      try {
        await apiClient.patch(rutaApi`/api/dispositivos/${deviceId}/responsable`, {
          nombre: nombre || undefined,
          email: email || undefined,
          telefono: telefono || undefined,
        })
        await consultar()
        return 'ok'
      } catch {
        return 'error'
      }
    },
    [consultar],
  )

  // HU-49: historial auditable de cambios (instalación, calibración,
  // responsable) de un dispositivo — de solo lectura.
  const obtenerHistorialConfiguracion = useCallback(
    async (deviceId: string): Promise<HistorialConfiguracion[]> => {
      const { data } = await apiClient.get<HistorialConfiguracion[]>(
        rutaApi`/api/dispositivos/${deviceId}/historial-configuracion`,
      )
      return data
    },
    [],
  )

  // HU-43: el alta emite la credencial MQTT; el token llega una sola vez.
  // B-12: contrato de DispositivoAltaRequest (`sensores_habilitados`).
  const registrarDispositivo = useCallback(async (payload: {
    device_id: string
    nombre: string
    ubicacion: string
    sensores: SensorHabilitado[]
  }): Promise<{ resultado: 'ok'; credencial: CredencialRotada } | { resultado: 'duplicado' | 'error' }> => {
    try {
      const { data } = await apiClient.post<DispositivoAlta>('/api/dispositivos', cuerpoAlta(payload))
      await consultar()
      return { resultado: 'ok', credencial: data.credencial }
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 409) return { resultado: 'duplicado' }
      return { resultado: 'error' }
    }
  }, [consultar])

  // HU-43/HU-44: el administrador declara hecha en la consola de EMQX la
  // operación que quedó pendiente (crear/actualizar o retirar el usuario).
  const confirmarBroker = useCallback(
    async (deviceId: string, nota: string | undefined, token?: string): Promise<'ok' | 'error'> => {
      try {
        // HU-44 esc. 2: con el broker por API, la rotación se confirma con el token ya cargado en el nodo.
        await apiClient.post(rutaApi`/api/dispositivos/${deviceId}/broker/confirmar`, { nota: nota || undefined, token: token || undefined })
        await consultar()
        return 'ok'
      } catch {
        return 'error'
      }
    },
    [consultar],
  )

  // HU-44 (caso E): con la consola ya corregida, expulsa la sesión del nodo y
  // reenvía el desafío de posesión.
  const reenviarDesafio = useCallback(
    async (deviceId: string): Promise<'ok' | 'error'> => {
      try {
        await apiClient.post(rutaApi`/api/dispositivos/${deviceId}/credenciales/reenviar-desafio`)
        await consultar()
        return 'ok'
      } catch {
        return 'error'
      }
    },
    [consultar],
  )

  // FE-003: contrato del backend (HU-44): rutas `/credenciales/...` y motivo
  // obligatorio, que queda en la auditoría. La rotación devuelve el token en
  // claro UNA sola vez; el llamador lo muestra y no lo guarda.
  const rotarCredencial = useCallback(
    async (deviceId: string, motivo: string, causa: CausaRotacion = 'preventiva'): Promise<CredencialRotada | null> => {
      try {
        const { data } = await apiClient.post<CredencialRotada>(
          rutaApi`/api/dispositivos/${deviceId}/credenciales/rotar`,
          { motivo, causa },
        )
        await consultar()
        return data
      } catch {
        return null
      }
    },
    [consultar],
  )

  // HU-44 esc. 3: devuelve lo que hizo el broker (null si la respuesta llegó
  // sin cuerpo); el llamador no informa éxito si no retiró y expulsó.
  const revocarCredencial = useCallback(
    async (deviceId: string, motivo: string): Promise<RevocacionCredencial | null | 'error'> => {
      try {
        const { data } = await apiClient.post<RevocacionCredencial | null>(
          rutaApi`/api/dispositivos/${deviceId}/credenciales/revocar`,
          { motivo },
        )
        await consultar()
        return data || null
      } catch {
        return 'error'
      }
    },
    [consultar],
  )

  const simularEscenario = useCallback(async (
    deviceId: string,
    escenario: 'sin_datos' | 'buffer_pendiente' | 'buffer_lleno' | 'falla_sensor' | 'puerta_abierta' | 'puerta_cerrada' | 'recuperar',
  ): Promise<boolean> => {
    try {
      await apiClient.post(rutaApi`/api/demo/dispositivos/${deviceId}/simulacion`, { escenario })
      await consultar()
      return true
    } catch {
      return false
    }
  }, [consultar])

  return {
    dispositivos,
    cargando,
    errorCarga,
    consultar,
    darDeBaja,
    registrarCalibracion,
    actualizarInstalacion,
    actualizarResponsable,
    obtenerHistorialConfiguracion,
    registrarDispositivo,
    rotarCredencial,
    revocarCredencial,
    confirmarBroker,
    reenviarDesafio,
    simularEscenario,
  }
}

export type SensorHabilitado = 'DS18B20' | 'SHT31' | 'MC-38'

/** B-12: cuerpo exacto de `POST /api/dispositivos` (probado contra el OpenAPI). */
export function cuerpoAlta(payload: { device_id: string; nombre: string; ubicacion: string; sensores: SensorHabilitado[] }) {
  return {
    device_id: payload.device_id,
    nombre: payload.nombre,
    ubicacion: payload.ubicacion,
    sensores_habilitados: payload.sensores,
  }
}

/** B-12: cuerpo exacto de `PATCH /api/dispositivos/{id}/calibracion` (compartido con el QF, HU-30). */
export { cuerpoCalibracion }

import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/infrastructure/sse/sseClient', () => ({ suscribirseTiempoReal: () => () => {} }))

import { useDispositivos } from '@/application/hooks/useDispositivos'
import { obtenerEvidenciaInferencia } from '@/application/hooks/useEvidenciaInferencia'
import { cuerpoCalibracion } from '@/application/hooks/useCalibracion'
import { cuerpoDesactivacion, cuerpoRegistroVersion } from '@/application/hooks/useVersionesModelo'
import { TIME_QUALITY_LECTURA } from '@/domain/entities/LecturaTermica'
import { OPERACIONES_BROKER, type ResultadoBajaBroker, type RevocacionCredencial } from '@/domain/entities/Dispositivo'
import { TIPOS_DISCREPANCIA } from '@/domain/entities/RegistroTrazabilidad'
import es from '@/infrastructure/i18n/locales/es.json'
import en from '@/infrastructure/i18n/locales/en.json'
import openapi from './openapi-backend.json'
import { instalarAdaptadorFalso } from '../ayudas'
import { errores, esquemaPeticion, existeRuta } from './validarOpenApi'

/**
 * B-12/B-13: pruebas de contrato frontend ↔ backend. Cada petición que emiten
 * los formularios de Dispositivos se valida contra el OpenAPI REAL del backend
 * (los esquemas Pydantic rechazan campos extra con 422). El modo demostración
 * aceptaba cualquier cosa, y por eso «sensores», «valid_until» y
 * «margen_aviso_dias» llegaron a producción sin que ninguna prueba fallara.
 */
describe('contrato con el backend — Dispositivos', () => {
  let adaptador: ReturnType<typeof instalarAdaptadorFalso>
  afterEach(() => adaptador?.restaurar())

  async function montar() {
    adaptador = instalarAdaptadorFalso((config) => {
      if (config.method === 'post' && config.url === '/api/dispositivos') {
        return { status: 201, data: { id: 'FARM-09', credencial: { device_id: 'FARM-09', token: 't', generado_en: '2026-10-26T00:00:00Z', sesion_broker_cerrada: null } } }
      }
      if (config.url?.endsWith('/credenciales/rotar')) return { data: { device_id: 'FARM-09', token: 't', generado_en: '', sesion_broker_cerrada: null } }
      return { data: [] }
    })
    const hook = renderHook(() => useDispositivos())
    await waitFor(() => expect(hook.result.current.cargando).toBe(false))
    return hook
  }

  it('cada formulario envía exactamente lo que acepta el backend', async () => {
    const { result } = await montar()
    await act(async () => {
      await result.current.registrarDispositivo({ device_id: 'FARM-09', nombre: 'Refri 1', ubicacion: 'Botica', sensores: ['DS18B20', 'SHT31'] })
      await result.current.registrarCalibracion('FARM-09', '2026-10-01', 'CERT-001', 'ok', '2027-10-01', 30)
      await result.current.actualizarInstalacion('FARM-09', 'Estante 2', '2026-10-02', undefined)
      await result.current.actualizarResponsable('FARM-09', 'QF Ana', 'ana@farmacia.pe', '+51999999999')
      await result.current.rotarCredencial('FARM-09', 'Rotación programada')
      await result.current.rotarCredencial('FARM-09', 'Token visto en un log', 'compromiso')
      await result.current.revocarCredencial('FARM-09', 'Equipo robado')
      await result.current.confirmarBroker('FARM-09', 'Usuario creado en la consola')
      await result.current.darDeBaja('FARM-09', 'reemplazo', 'Falla', undefined)
    })

    const escrituras = adaptador.peticiones.filter((p) => p.method !== 'get')
    expect(escrituras).toHaveLength(9)
    for (const peticion of escrituras) {
      const cuerpo = JSON.parse((peticion.data as string | undefined) ?? '{}')
      expect({ ruta: `${peticion.method} ${peticion.url}`, errores: errores(cuerpo, esquemaPeticion(peticion.method!, peticion.url!)) })
        .toEqual({ ruta: `${peticion.method} ${peticion.url}`, errores: [] })
    }
  })

  it('el validador detecta los campos que antes provocaban 422', () => {
    const alta = esquemaPeticion('post', '/api/dispositivos')
    expect(errores({ device_id: 'FARM-09', sensores: ['DS18B20'] }, alta)).toContain(
      '$.sensores: campo no admitido (el backend responde 422)',
    )
    const calibracion = esquemaPeticion('patch', '/api/dispositivos/FARM-09/calibracion')
    expect(errores({ fecha_calibracion: '2026-10-01', numero_certificado: 'C', valid_until: '2027-10-01' }, calibracion))
      .toContain('$.valid_until: campo no admitido (el backend responde 422)')
  })

  it('la evidencia de inferencia usa la ruta del backend', async () => {
    adaptador = instalarAdaptadorFalso(() => ({
      data: {
        lectura_id: 'L1', device_id: 'FARM-09', timestamp_inferencia: '2026-10-26T00:00:00Z', modelo_version: 'v3',
        vector_features: { temperatura_interna: 5 }, probabilidades_por_clase: { normal: 0.9 }, clasificacion_final: 'normal',
        confianza: 0.9, origen_clasificacion: 'random_forest', version_era_activa_y_aprobada_en_ese_momento: null,
        estado_inferencia: 'completada', excursion_confirmada: false, riesgo_efectivo: 'normal', ia_experimental: true,
      },
    }))
    const evidencia = await obtenerEvidenciaInferencia('L1')

    const peticion = adaptador.peticiones[0]
    expect(existeRuta('get', peticion.url!)).toBe(true)
    // HU-47: `ia_experimental` es el modelo no aprobado, no la demo.
    expect(evidencia).toMatchObject({
      reading_id: 'L1', model_class: 'normal', effective_risk: 'normal',
      datos_simulados: false, ia_experimental: true, version_activa_y_aprobada: null,
    })
  })

  it('HU-47: mapea el cruce con el versionado operativo (HU-46)', async () => {
    adaptador = instalarAdaptadorFalso(() => ({
      data: {
        lectura_id: 'L2', device_id: 'FARM-09', timestamp_inferencia: '2026-10-26T00:00:00Z', modelo_version: 'v4',
        vector_features: {}, probabilidades_por_clase: null, clasificacion_final: 'normal', confianza: 0.9,
        origen_clasificacion: 'random_forest', version_era_activa_y_aprobada_en_ese_momento: false,
        version_activa_en_ese_momento: 'v3', estado_inferencia: 'completada', excursion_confirmada: false,
        riesgo_efectivo: 'normal', ia_experimental: false,
      },
    }))
    const evidencia = await obtenerEvidenciaInferencia('L2')
    expect(evidencia).toMatchObject({ ia_experimental: false, version_activa_y_aprobada: false, version_activa_en_ese_momento: 'v3' })
  })

  it('HU-30 / HU-46: rutas y cuerpos nuevos coinciden con el backend', () => {
    expect(existeRuta('get', '/api/dispositivos/estado-operativo')).toBe(true)
    expect(existeRuta('get', '/api/ia/modelo/versiones')).toBe(true)
    expect(existeRuta('post', '/api/ia/modelo/versiones')).toBe(true)
    expect(existeRuta('post', '/api/ia/modelo/versiones/4.0.0/activar')).toBe(true)
    // Lo que sale por la red: JSON.stringify omite los `undefined`.
    const calibracion = JSON.parse(JSON.stringify(cuerpoCalibracion('2026-10-01', 'CERT-1', undefined, '2027-10-01', 30)))
    expect(errores(calibracion, esquemaPeticion('patch', '/api/dispositivos/FARM-09/calibracion'))).toEqual([])
    const minima = cuerpoRegistroVersion({
      version: '4.0.0', model_hash: 'f'.repeat(64), feature_schema_version: '4', dataset_version: 'd',
      scikit_learn_version: '1.9.0', python_version: '3.12', trained_at: '2026-10-20T10:00:00.000Z',
      horizonte_min: null, metricas: null, particiones: null,
    })
    expect(Object.keys(minima)).not.toContain('metricas')
    expect(errores(minima, esquemaPeticion('post', '/api/ia/modelo/versiones'))).toEqual([])
  })

  it('P-12: la desactivación usa la ruta y el cuerpo del contrato ({motivo} de 10 a 500 caracteres)', () => {
    const ruta = '/api/ia/modelo/versiones/4.0.0/desactivar'
    expect(existeRuta('post', ruta)).toBe(true)
    const esquema = esquemaPeticion('post', ruta)
    expect(errores(cuerpoDesactivacion('  Vuelta atrás por falsas alarmas  '), esquema)).toEqual([])
    expect(cuerpoDesactivacion('  Vuelta atrás  ')).toEqual({ motivo: 'Vuelta atrás' })
    expect(errores({ motivo: 'corto' }, esquema)).toContain('$.motivo: menor que minLength')
    expect(errores({ motivo: 'x'.repeat(501) }, esquema)).toContain('$.motivo: excede maxLength')
    expect(errores({ motivo: 'Vuelta atrás por falsas alarmas', version: '4.0.0' }, esquema)).toContain(
      '$.version: campo no admitido (el backend responde 422)',
    )
  })

  it('B-15: time_quality de las lecturas usa los valores que publica la API', () => {
    const propiedad = (openapi as unknown as {
      components: { schemas: Record<string, { properties: Record<string, { anyOf: Array<{ enum?: string[] }> }> }> }
    }).components.schemas.LecturaResponse.properties.time_quality
    const valores = propiedad.anyOf.find((o) => o.enum)?.enum ?? []
    expect([...valores].sort()).toEqual([...TIME_QUALITY_LECTURA].sort())
  })

  it('HU-44 esc. 3: la revocación responde 200 con RevocacionCredencialResponse', () => {
    const operacion = (openapi as unknown as {
      paths: Record<string, Record<string, { responses: Record<string, { content?: Record<string, { schema: { $ref?: string } }> }> }>>
    }).paths['/api/dispositivos/{device_id}/credenciales/revocar'].post
    expect(operacion.responses['200']?.content?.['application/json'].schema.$ref).toBe('#/components/schemas/RevocacionCredencialResponse')
    const esquema = (openapi as unknown as { components: { schemas: Record<string, { properties: Record<string, unknown>; required: string[] }> } })
      .components.schemas.RevocacionCredencialResponse
    const ejemplo: Required<RevocacionCredencial> = {
      device_id: 'FARM-09', revocada_en: '2026-11-29T10:00:00Z', credencial_broker_retirada: true, sesion_broker_cerrada: false,
      broker_pendiente: 'expulsar_sesion', broker_pendiente_motivo: 'api_broker_error', mensaje_broker: 'Reintente la expulsión.',
      resultado_broker: 'error', evento_id: '6b1f3a3e-1c1e-4b55-9a0b-2b7a3c2d1e10',
    }
    expect(Object.keys(ejemplo).sort()).toEqual(Object.keys(esquema.properties).sort())
    expect(errores(ejemplo, { $ref: '#/components/schemas/RevocacionCredencialResponse' })).toEqual([])
  })

  it('HU-44 esc. 3: la baja responde con el resultado en el broker (DispositivoBajaResponse)', () => {
    const operacion = (openapi as unknown as {
      paths: Record<string, Record<string, { responses: Record<string, { content?: Record<string, { schema: { $ref?: string } }> }> }>>
    }).paths['/api/dispositivos/{device_id}/baja'].post
    expect(operacion.responses['200']?.content?.['application/json'].schema.$ref).toBe('#/components/schemas/DispositivoBajaResponse')
    const esquema = (openapi as unknown as { components: { schemas: Record<string, { properties: Record<string, unknown> }> } })
      .components.schemas.DispositivoBajaResponse
    const campos: Array<keyof Required<ResultadoBajaBroker>> = [
      'credencial_broker_retirada', 'sesion_broker_cerrada', 'broker_pendiente', 'mensaje_broker', 'resultado_broker', 'evento_id',
    ]
    for (const campo of campos) expect(esquema.properties).toHaveProperty(campo)
  })

  it('HU-44 esc. 3: broker_pendiente usa las operaciones que publica la API, todas traducidas', () => {
    const esquemas = (openapi as unknown as {
      components: { schemas: Record<string, { properties: Record<string, { anyOf: Array<{ enum?: string[] }> }> }> }
    }).components.schemas
    for (const nombre of ['DispositivoResponse', 'RevocacionCredencialResponse']) {
      const valores = esquemas[nombre].properties.broker_pendiente.anyOf.find((o) => o.enum)?.enum ?? []
      expect({ nombre, valores: [...valores].sort() }).toEqual({ nombre, valores: [...OPERACIONES_BROKER].sort() })
    }
    for (const locale of [es, en] as unknown as Array<{ dispositivos: Record<string, Record<string, string>> }>) {
      for (const operacion of OPERACIONES_BROKER) {
        expect(locale.dispositivos.brokerPendiente[operacion]).toBeTruthy()
        expect(locale.dispositivos.confirmarBrokerDescripcion[operacion]).toContain('{{id}}')
      }
    }
  })
})

describe('contrato con el backend — HU-37 verificación por dispositivo y periodo', () => {
  type Propiedad = { enum?: string[]; anyOf?: Array<{ enum?: string[] }> }
  const esquemas = (openapi as unknown as { components: { schemas: Record<string, { properties: Record<string, Propiedad> }> } })
    .components.schemas

  it('tipo_discrepancia usa los valores que publica la API, todos traducidos', () => {
    const valores = esquemas.EstadoRegistroSegmentoResponse.properties.tipo_discrepancia.anyOf?.find((o) => o.enum)?.enum ?? []
    expect([...valores].sort()).toEqual([...TIPOS_DISCREPANCIA].sort())
    for (const locale of [es, en] as unknown as Array<{ trazabilidad: Record<string, string> }>) {
      for (const tipo of TIPOS_DISCREPANCIA) expect(locale.trazabilidad[`discrepancia_${tipo}`]).toBeTruthy()
    }
  })

  it('el frontend conoce los campos nuevos del segmento', () => {
    expect(Object.keys(esquemas.EstadoRegistroSegmentoResponse.properties)).toEqual(
      expect.arrayContaining(['lectura_id', 'campos_discrepantes', 'origen_id']),
    )
    expect(esquemas.EstadoRegistroSegmentoResponse.properties.origen_id.enum).toEqual(['eslabon', 'lectura'])
    expect(Object.keys(esquemas.VerificacionSegmentoResponse.properties)).toContain('primer_lectura_sin_eslabon')
  })
})

describe('contrato con el backend — HU-28 rectificación', () => {
  let adaptador: ReturnType<typeof instalarAdaptadorFalso>
  afterEach(() => adaptador?.restaurar())

  it('la rectificación envía solo campos que AccionCorrectivaRectificarRequest acepta', async () => {
    const { useAlertas } = await import('@/application/hooks/useAlertas')
    adaptador = instalarAdaptadorFalso(() => ({ data: [] }))
    const { result } = renderHook(() => useAlertas())
    await act(async () => {
      await result.current.rectificarAccion('3f2b9c1e-7d4a-4f6b-9a0e-1c2d3e4f5a6b', { justificacion: 'Excursión de 55 min', decision: 'Cuarentena' }, 'Duración mal calculada.')
    })
    const peticion = adaptador.peticiones.find((p) => p.method === 'post')!
    const cuerpo = JSON.parse(peticion.data as string)
    expect(cuerpo).toEqual({ justificacion: 'Excursión de 55 min', decision: 'Cuarentena', motivo_rectificacion: 'Duración mal calculada.' })
    expect(errores(cuerpo, esquemaPeticion('post', peticion.url))).toEqual([])
  })
})

/**
 * HU-38: el reporte BPA trae el resumen del periodo completo y el CSV completo
 * se descarga del servidor. La vista y el hook usan esas claves.
 */
describe('contrato con el backend — reporte BPA completo (HU-38)', () => {
  const esquemas = (openapi as unknown as { components: { schemas: Record<string, { properties: Record<string, unknown> }> } })
    .components.schemas

  it('el CSV completo es una ruta GET del backend', () => {
    expect(existeRuta('get', '/api/reportes/bpa/csv')).toBe(true)
  })

  it('el JSON declara el resumen y si es del periodo completo', () => {
    expect(Object.keys(esquemas.ReporteBPAResponse.properties)).toEqual(
      expect.arrayContaining(['resumen', 'resumen_completo', 'lecturas_truncadas', 'limite_por_coleccion']),
    )
    expect(Object.keys(esquemas.ResumenReporteBPAResponse.properties)).toEqual(
      expect.arrayContaining([
        'total_lecturas', 'lecturas_fuera_rango', 'lecturas_bajo_rango', 'lecturas_sobre_rango', 'temp_minima',
        'temp_maxima', 'temp_promedio', 'total_alertas', 'alertas_por_nivel', 'alertas_por_estado',
        'total_registros_trazabilidad', 'ultima_verificacion', 'acciones_correctivas', 'incidentes', 'brechas',
        'tiempo', 'por_equipo', 'serie',
      ]),
    )
  })
})

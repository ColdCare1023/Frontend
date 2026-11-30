import { ESTADOS_RIESGO, type EstadoRiesgo } from '@/domain/entities/LecturaTermica'
import { apiClient } from '@/infrastructure/api/apiClient'
import { MODO_DEMO } from '@/infrastructure/demo/modoDemo'
import { rutaApi } from '@/lib/rutaApi'

/**
 * HU-18 esc. 4 / HU-47 esc. 1: predicción del modelo preventivo registrada
 * para la lectura (`prediccion_preventiva` de `GET /api/ia/inferencia/{id}`).
 * En modo sombra es solo evidencia: no cambia el riesgo efectivo ni la clase.
 */
export interface PrediccionPreventivaEvidencia {
  modo: string
  /** «ok» si el modelo clasificó; si no, el motivo codificado (sin clase). */
  estado: string
  clase: 'normal' | 'riesgo_preventivo' | null
  /** Probabilidad de riesgo_preventivo (predict_proba); null sin clase. */
  puntuacion: number | null
  puntuacion_calibrada: boolean
  umbral: number | null
  horizonte_min: number | null
  modelo_version: string | null
  modelo_sha256: string | null
  /** Versión del esquema de características con que corrió. */
  conjunto_features: string | null
  inferido_en: string | null
  probabilidades: Record<string, number> | null
  motivo: string | null
  /** Estado de la versión en el registro de gobierno al inferir. */
  estado_registro: string | null
  /** aprobada / no_aprobada / sin_aprobacion_registrada (vigente al inferir). */
  politica_operativa: string | null
}

export interface EvidenciaInferencia {
  reading_id: string
  model_version: string | null
  inference_at: string | null
  inference_status: 'completada' | 'omitida' | 'fallida' | 'modelo_no_disponible' | null
  model_class: string | null
  probabilities: Record<string, number> | null
  /**
   * HU-18 esc. 1 / HU-47 esc. 1: false = salida de predict_proba que el modelo
   * no declara calibrada; null = no consta (modelo legado o backend anterior).
   */
  probabilities_calibrated?: boolean | null
  feature_vector: Record<string, number | boolean | null>
  horizon_min?: number | null
  /**
   * HU-18 esc. 4: qué modelo clasificó y cómo se declara su horizonte
   * («sin_horizonte»: el legado clasifica el instante). null si el backend
   * no lo informa (anterior) o no hubo inferencia.
   */
  model_type?: 'legado' | 'preventivo' | null
  horizon_declaration?: 'con_horizonte' | 'sin_horizonte' | 'no_consta' | null
  feature_schema_version?: string | null
  operating_policy?: string | null
  excursion_confirmada: boolean
  effective_risk: string | null
  /**
   * HU-34 esc. 4: estado que se rotula (distingue «sin clasificación IA» y
   * «falla de sensor» de Normal). null si el backend no lo informa.
   */
  estado_riesgo?: EstadoRiesgo | null
  /** Solo en modo demostración: evidencia simulada, no del modelo real. */
  datos_simulados?: boolean
  /** HU-47: la clasificación la hizo el modelo en modo experimental (no aprobado). */
  ia_experimental?: boolean
  /**
   * HU-47 esc. 2: la versión que clasificó era la activa y aprobada en ese
   * momento. null = no hubo inferencia que cruzar con el versionado (HU-46).
   */
  version_activa_y_aprobada?: boolean | null
  /** Versión registrada que estaba activa al clasificar (null si ninguna). */
  version_activa_en_ese_momento?: string | null
  /** HU-18 esc. 4: null si no hay predicción preventiva o el backend no la informa. */
  prediccion_preventiva?: PrediccionPreventivaEvidencia | null
}

/** B-13: respuesta real de `GET /api/ia/inferencia/{lectura_id}` (HU-47). */
export interface InferenciaLecturaApi {
  lectura_id: string
  device_id: string
  timestamp_inferencia: string
  modelo_version: string | null
  vector_features: Record<string, number> | null
  probabilidades_por_clase: Record<string, number> | null
  clasificacion_final: string | null
  confianza: number | null
  origen_clasificacion: string | null
  version_era_activa_y_aprobada_en_ese_momento: boolean | null
  version_activa_en_ese_momento?: string | null
  /** HU-18/HU-47: ausente en backends anteriores. */
  probabilidades_calibradas?: boolean | null
  estado_inferencia: EvidenciaInferencia['inference_status']
  excursion_confirmada: boolean
  riesgo_efectivo: string | null
  /** HU-34 esc. 4: ausente en backends anteriores. */
  estado_riesgo?: string | null
  ia_experimental: boolean
  horizonte_min?: number | null
  /** HU-18 esc. 4 (R5): ausentes en backends anteriores. */
  clase_modelo?: string | null
  modelo_tipo?: string | null
  horizonte_declaracion?: string | null
  feature_schema_version?: string | null
  politica_operativa?: string | null
  /** HU-18 esc. 4 (B5): ausente en backends anteriores. */
  prediccion_preventiva?: Partial<PrediccionPreventivaEvidencia> | null
}

/** Normaliza el bloque preventivo; un backend anterior no lo envía (null). */
function aPrediccionPreventiva(api: InferenciaLecturaApi['prediccion_preventiva']): PrediccionPreventivaEvidencia | null {
  if (!api || typeof api !== 'object' || typeof api.modo !== 'string' || typeof api.estado !== 'string') return null
  return {
    modo: api.modo,
    estado: api.estado,
    clase: api.clase === 'normal' || api.clase === 'riesgo_preventivo' ? api.clase : null,
    puntuacion: typeof api.puntuacion === 'number' ? api.puntuacion : null,
    puntuacion_calibrada: api.puntuacion_calibrada === true,
    umbral: typeof api.umbral === 'number' ? api.umbral : null,
    horizonte_min: typeof api.horizonte_min === 'number' ? api.horizonte_min : null,
    modelo_version: api.modelo_version ?? null,
    modelo_sha256: api.modelo_sha256 ?? null,
    conjunto_features: api.conjunto_features ?? null,
    inferido_en: api.inferido_en ?? null,
    probabilidades: api.probabilidades ?? null,
    motivo: api.motivo ?? null,
    estado_registro: api.estado_registro ?? null,
    politica_operativa: api.politica_operativa ?? null,
  }
}

/** Clases que puede producir el modelo (binario). `excursion_critica` es solo de la regla 2-8 °C. */
const CLASES_DEL_MODELO = ['normal', 'riesgo_preventivo']

/**
 * HU-18 esc. 4: clase propuesta por el modelo. Con `clase_modelo` (backend
 * R5) se usa tal cual; un backend anterior solo da `clasificacion_final`, que
 * puede ser la excursión decidida por la regla: esa nunca se presenta como
 * clase del modelo.
 */
function claseDelModelo(api: InferenciaLecturaApi): string | null {
  if ('clase_modelo' in api) return CLASES_DEL_MODELO.includes(api.clase_modelo ?? '') ? (api.clase_modelo as string) : null
  return api.clasificacion_final === 'excursion_critica' ? null : api.clasificacion_final
}

export function aEvidencia(api: InferenciaLecturaApi): EvidenciaInferencia {
  return {
    reading_id: api.lectura_id,
    model_version: api.modelo_version,
    inference_at: api.timestamp_inferencia,
    inference_status: api.estado_inferencia ?? null,
    model_class: claseDelModelo(api),
    probabilities: api.probabilidades_por_clase,
    probabilities_calibrated: typeof api.probabilidades_calibradas === 'boolean' ? api.probabilidades_calibradas : null,
    feature_vector: api.vector_features ?? {},
    excursion_confirmada: api.excursion_confirmada,
    effective_risk: api.riesgo_efectivo,
    estado_riesgo: (ESTADOS_RIESGO as readonly string[]).includes(api.estado_riesgo ?? '')
      ? (api.estado_riesgo as EstadoRiesgo)
      : null,
    // HU-47: «Ejemplo simulado» solo en la demo; con datos reales, el modelo
    // experimental se rotula como tal (antes `ia_experimental` se tomaba como demo).
    datos_simulados: MODO_DEMO,
    ia_experimental: api.ia_experimental === true,
    version_activa_y_aprobada: api.version_era_activa_y_aprobada_en_ese_momento ?? null,
    version_activa_en_ese_momento: api.version_activa_en_ese_momento ?? null,
    horizon_min: api.horizonte_min ?? null,
    model_type: api.modelo_tipo === 'legado' || api.modelo_tipo === 'preventivo' ? api.modelo_tipo : null,
    horizon_declaration:
      api.horizonte_declaracion === 'con_horizonte' || api.horizonte_declaracion === 'sin_horizonte' ||
      api.horizonte_declaracion === 'no_consta'
        ? api.horizonte_declaracion
        : null,
    feature_schema_version: api.feature_schema_version ?? null,
    operating_policy: api.politica_operativa ?? null,
    prediccion_preventiva: aPrediccionPreventiva(api.prediccion_preventiva),
  }
}

export async function obtenerEvidenciaInferencia(readingId: string): Promise<EvidenciaInferencia> {
  const { data } = await apiClient.get<InferenciaLecturaApi>(rutaApi`/api/ia/inferencia/${readingId}`)
  return aEvidencia(data)
}

import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { aEvidencia, type EvidenciaInferencia, type InferenciaLecturaApi } from '@/application/hooks/useEvidenciaInferencia'
import type { LecturaTermica } from '@/domain/entities/LecturaTermica'
import { PanelEvidencia } from '@/presentation/pages/historial/PanelEvidencia'

const LECTURA = {
  id: 'l-1',
  device_id: 'FARM-01-CDL',
  timestamp: '2026-10-26T12:00:00Z',
  temperatura_interna: 5.1,
  nivel_riesgo: 'normal',
  riesgo_efectivo: 'normal',
  estado_inferencia: 'completada',
  excursion_confirmada: false,
} as LecturaTermica

function api(over: Partial<InferenciaLecturaApi> = {}): InferenciaLecturaApi {
  return {
    lectura_id: 'l-1',
    device_id: 'FARM-01-CDL',
    timestamp_inferencia: '2026-10-26T12:00:01Z',
    modelo_version: '4.0.0-binario',
    vector_features: { temperatura_interna: 5.1 },
    probabilidades_por_clase: { normal: 0.91, riesgo_preventivo: 0.09 },
    clasificacion_final: 'normal',
    confianza: 0.91,
    origen_clasificacion: 'random_forest',
    version_era_activa_y_aprobada_en_ese_momento: false,
    version_activa_en_ese_momento: null,
    estado_inferencia: 'completada',
    excursion_confirmada: false,
    riesgo_efectivo: 'normal',
    ia_experimental: true,
    ...over,
  }
}

function montar(evidencia: EvidenciaInferencia, lectura: LecturaTermica = LECTURA) {
  render(<PanelEvidencia lectura={lectura} evidencia={evidencia} cargando={false} error={false} onCerrar={vi.fn()} />)
}

/** Insignia del «Riesgo efectivo» (la primera del panel). */
function estadoRotulado(): string | null {
  return document.querySelector('[data-estado-riesgo]')?.getAttribute('data-estado-riesgo') ?? null
}

/** HU-47: la evidencia real no lleva rótulos de demostración. */
describe('PanelEvidencia (HU-47)', () => {
  it('con datos reales de un modelo experimental lo rotula como no aprobado, sin «Ejemplo simulado»', () => {
    montar(aEvidencia(api()))
    expect(screen.getByText('Modelo en prueba (no aprobado).')).toBeInTheDocument()
    expect(screen.queryByText(/Ejemplo simulado/)).not.toBeInTheDocument()
    expect(screen.queryByText('Probabilidades ilustrativas')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Probabilidades del modelo' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Datos de entrada del modelo' })).toBeInTheDocument()
  })

  it('muestra si la versión era la activa y aprobada al clasificar (esc. 2)', () => {
    montar(aEvidencia(api({ version_activa_en_ese_momento: '3.9.0' })))
    expect(screen.getByText('Versión activa y aprobada al clasificar')).toBeInTheDocument()
    expect(screen.getByTestId('version-aprobada-al-clasificar')).toHaveTextContent('No')
    expect(screen.getByText('La versión activa en ese momento era 3.9.0.')).toBeInTheDocument()
  })

  it('con una versión aprobada responde «Sí» y no rotula experimental', () => {
    montar(aEvidencia(api({ ia_experimental: false, version_era_activa_y_aprobada_en_ese_momento: true, version_activa_en_ese_momento: '4.0.0-binario' })))
    expect(screen.getByTestId('version-aprobada-al-clasificar')).toHaveTextContent('Sí')
    expect(screen.queryByText('Modelo en prueba (no aprobado).')).not.toBeInTheDocument()
  })

  it('inferencia del preventivo activo y aprobado (backend con registro): «Sí» y política «Versión aprobada»', () => {
    montar(
      aEvidencia(
        api({
          modelo_version: 'p-1.0.0',
          ia_experimental: false,
          version_era_activa_y_aprobada_en_ese_momento: true,
          version_activa_en_ese_momento: 'p-1.0.0',
          politica_operativa: 'aprobada',
          horizonte_min: 30,
          feature_schema_version: '4',
        }),
      ),
    )
    expect(screen.getByText('Versión activa y aprobada al clasificar')).toBeInTheDocument()
    expect(screen.getByTestId('version-aprobada-al-clasificar')).toHaveTextContent(/^Sí$/)
    expect(screen.getByText('Versión aprobada')).toBeInTheDocument()
    expect(screen.getByText('30 min')).toBeInTheDocument()
    expect(screen.queryByText('Modelo en prueba (no aprobado).')).not.toBeInTheDocument()
  })

  it('sin inferencia del modelo no afirma ni niega la aprobación', () => {
    montar(aEvidencia(api({ version_era_activa_y_aprobada_en_ese_momento: null, estado_inferencia: 'omitida', clasificacion_final: null })))
    expect(screen.getByTestId('version-aprobada-al-clasificar')).toHaveTextContent('Sin dato: el modelo no clasificó esta lectura')
  })

  it('el rótulo «Ejemplo simulado» queda solo para la demostración', () => {
    montar({ ...aEvidencia(api()), datos_simulados: true })
    expect(screen.getByText(/Ejemplo simulado/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Probabilidades ilustrativas' })).toBeInTheDocument()
    expect(screen.queryByText('Modelo en prueba (no aprobado).')).not.toBeInTheDocument()
  })
})

/** HU-34 esc. 4 (P2 de la re-auditoría): la insignia del panel usa `estado_riesgo`. */
describe('PanelEvidencia: estado de riesgo rotulado (HU-34)', () => {
  it('una lectura sin clasificación IA no se rotula «Normal» aunque el riesgo efectivo lo sea', () => {
    montar(aEvidencia(api({ estado_inferencia: 'omitida', clasificacion_final: null, estado_riesgo: 'sin_clasificacion_ia' })))
    expect(estadoRotulado()).toBe('sin_clasificacion_ia')
    expect(screen.getAllByText('Sin clasificación IA').length).toBeGreaterThan(0)
  })

  it('una falla de sensor se rotula como tal', () => {
    montar(aEvidencia(api({ estado_riesgo: 'falla_sensor', riesgo_efectivo: null })))
    expect(estadoRotulado()).toBe('falla_sensor')
  })

  it('sin `estado_riesgo` (backend anterior) usa el mismo estado que la fila del Historial', () => {
    const sinInferencia = { ...LECTURA, estado_inferencia: 'omitida', nivel_riesgo: null } as LecturaTermica
    montar(aEvidencia(api({ estado_inferencia: 'omitida', clasificacion_final: null })), sinInferencia)
    expect(estadoRotulado()).toBe('sin_clasificacion_ia')
  })

  it('un valor desconocido de `estado_riesgo` no se rotula: cae al estado de la lectura', () => {
    const evidencia = aEvidencia(api({ estado_riesgo: 'otro' }))
    expect(evidencia.estado_riesgo).toBeNull()
    montar(evidencia)
    expect(estadoRotulado()).toBe('normal')
  })
})

/** HU-18 esc. 1 / HU-47 esc. 1: probabilidades de ambas clases del preventivo. */
describe('PanelEvidencia: probabilidades sin calibrar (HU-18/HU-47)', () => {
  it('muestra las dos clases y avisa que la salida de predict_proba no está calibrada', () => {
    montar(
      aEvidencia(
        api({
          modelo_version: 'p-1.0.0',
          ia_experimental: false,
          probabilidades_por_clase: { normal: 0.2, riesgo_preventivo: 0.8 },
          probabilidades_calibradas: false,
          clasificacion_final: 'riesgo_preventivo',
        }),
      ),
    )
    expect(screen.getByRole('heading', { name: 'Probabilidades del modelo' })).toBeInTheDocument()
    expect(screen.getByTestId('probabilidades-sin-calibrar')).toHaveTextContent(/sin calibrar/)
    expect(screen.getByText('20.0 %')).toBeInTheDocument()
    expect(screen.getByText('80.0 %')).toBeInTheDocument()
  })

  it('sin el dato (modelo legado o backend anterior) no añade la nota', () => {
    const evidencia = aEvidencia(api())
    expect(evidencia.probabilities_calibrated).toBeNull()
    montar(evidencia)
    expect(screen.queryByTestId('probabilidades-sin-calibrar')).not.toBeInTheDocument()
  })

  it('con probabilidades declaradas calibradas tampoco la añade', () => {
    montar(aEvidencia(api({ probabilidades_calibradas: true })))
    expect(screen.queryByTestId('probabilidades-sin-calibrar')).not.toBeInTheDocument()
  })
})

/**
 * HU-18 esc. 4 / HU-47 esc. 1: el backend (B5) incluye en la evidencia la
 * predicción del modelo preventivo de esa lectura. En sombra es solo evidencia:
 * se rotula como tal y no reemplaza el riesgo efectivo.
 */
describe('PanelEvidencia: predicción preventiva (HU-18/HU-47)', () => {
  const prediccion = {
    modo: 'sombra',
    estado: 'ok',
    clase: 'riesgo_preventivo' as const,
    puntuacion: 0.72,
    puntuacion_calibrada: false,
    umbral: 0.5,
    horizonte_min: 30,
    modelo_version: 'p-1.2.0',
    modelo_sha256: 'a'.repeat(64),
    conjunto_features: 'ds18b20+sht31',
    inferido_en: '2026-10-26T12:00:02Z',
    probabilidades: { normal: 0.28, riesgo_preventivo: 0.72 },
    motivo: null,
    estado_registro: 'EXPERIMENTAL',
    politica_operativa: 'no_aprobada',
  }

  it('muestra versión, H, esquema, clase, probabilidad, política y estado, rotulada como modo sombra', () => {
    montar(aEvidencia(api({ prediccion_preventiva: prediccion })))
    const bloque = within(screen.getByRole('region', { name: 'Predicción preventiva' }))
    expect(bloque.getByText('Modo sombra — no decide el riesgo')).toBeInTheDocument()
    expect(bloque.getByText('p-1.2.0')).toBeInTheDocument()
    expect(bloque.getByText('30 min')).toBeInTheDocument()
    expect(bloque.getByText('ds18b20+sht31')).toBeInTheDocument()
    expect(bloque.getByText('A punto de salir del rango')).toBeInTheDocument()
    expect(bloque.getByText('72.0 %')).toBeInTheDocument()
    expect(bloque.getByText('Versión no aprobada')).toBeInTheDocument()
    expect(bloque.getByText('Experimental')).toBeInTheDocument()
    expect(bloque.getByText('Clasificó la lectura')).toBeInTheDocument()
    // No sustituye el riesgo efectivo de la lectura (sigue Normal).
    expect(estadoRotulado()).toBe('normal')
  })

  it('una predicción sin clase no inventa probabilidad y dice por qué', () => {
    montar(aEvidencia(api({
      prediccion_preventiva: { ...prediccion, estado: 'historial_insuficiente', clase: null, puntuacion: null, probabilidades: null, motivo: 'Faltan lecturas en la ventana' },
    })))
    const bloque = within(screen.getByRole('region', { name: 'Predicción preventiva' }))
    expect(bloque.getByText('historial insuficiente')).toBeInTheDocument()
    expect(bloque.getByText('Faltan lecturas en la ventana')).toBeInTheDocument()
    expect(bloque.queryByText(/%$/)).not.toBeInTheDocument()
  })

  it('sin el bloque (backend anterior o lectura sin predicción) no muestra la sección', () => {
    const evidencia = aEvidencia(api())
    expect(evidencia.prediccion_preventiva).toBeNull()
    montar(evidencia)
    expect(screen.queryByRole('region', { name: 'Predicción preventiva' })).not.toBeInTheDocument()
  })

  it('el modelo legado que clasificó sin horizonte registrado dice «Sin horizonte», no un guion', () => {
    montar(aEvidencia(api({ horizonte_min: null, feature_schema_version: null })))
    expect(screen.getByTestId('horizonte-modelo')).toHaveTextContent('Sin horizonte registrado')
  })

  it('el legado que clasificó sin versión registrada también dice «Sin horizonte» (HU-18 esc. 4)', () => {
    montar(aEvidencia(api({ modelo_version: null, horizonte_min: null, clasificacion_final: 'normal' })))
    expect(screen.getByTestId('horizonte-modelo')).toHaveTextContent('Sin horizonte registrado')
  })

  it('una inferencia completada sin versión ni clase tampoco deja el horizonte en guion', () => {
    montar(aEvidencia(api({ modelo_version: null, horizonte_min: null, clasificacion_final: null, estado_inferencia: 'completada' })))
    expect(screen.getByTestId('horizonte-modelo')).toHaveTextContent('Sin horizonte registrado')
  })

  it('sin inferencia del modelo el horizonte queda en guion', () => {
    montar(aEvidencia(api({ modelo_version: null, estado_inferencia: 'omitida', clasificacion_final: null })))
    expect(screen.getByTestId('horizonte-modelo')).toHaveTextContent('—')
  })

  it('el legado anterior a `estado_inferencia` que dejó clase sin versión dice «Sin horizonte»', () => {
    montar(aEvidencia(api({ modelo_version: null, horizonte_min: null, clasificacion_final: 'alerta', estado_inferencia: null })))
    expect(screen.getByTestId('horizonte-modelo')).toHaveTextContent('Sin horizonte registrado')
  })

  // El backend llena `clasificacion_final` (nivel_riesgo) con la regla
  // determinista aunque el modelo no se ejecute, y guarda la versión cargada
  // aunque no llegara a inferir: ni la clase ni la versión prueban inferencia.
  it.each([
    ['omitida con excursión por regla', { estado_inferencia: 'omitida' as const, clasificacion_final: 'excursion_critica' }],
    ['modelo no disponible con nivel de regla', { estado_inferencia: 'modelo_no_disponible' as const, clasificacion_final: 'normal' }],
    ['fallida con nivel de regla', { estado_inferencia: 'fallida' as const, clasificacion_final: 'alerta' }],
    ['omitida con versión cargada', { estado_inferencia: 'omitida' as const, clasificacion_final: 'normal', modelo_version: 'v1.0.0' }],
  ])('sin inferencia (%s) el horizonte queda en guion', (_caso, campos) => {
    montar(aEvidencia(api({ modelo_version: null, horizonte_min: null, ...campos })))
    expect(screen.getByTestId('horizonte-modelo')).toHaveTextContent('—')
  })
})

/**
 * HU-47 esc. 1: «excursion_critica se muestra, cuando corresponda, como
 * resultado independiente de la regla determinista y no como probabilidad del
 * modelo». Lectura a 9.4 °C: la regla confirma la excursión y el riesgo
 * efectivo es crítico, mientras el modelo (binario) conserva su propia clase y
 * sus dos probabilidades.
 */
describe('PanelEvidencia: excursión confirmada por la regla (HU-47 esc. 1)', () => {
  const excursion = () =>
    aEvidencia(
      api({
        modelo_version: 'p-1.0.0',
        ia_experimental: false,
        vector_features: { temperatura_interna: 9.4, temperatura_ambiental: 24.1 },
        probabilidades_por_clase: { normal: 0.35, riesgo_preventivo: 0.65 },
        clasificacion_final: 'riesgo_preventivo',
        confianza: 0.65,
        excursion_confirmada: true,
        riesgo_efectivo: 'excursion_critica',
        estado_riesgo: 'excursion_critica',
      }),
    )
  const lecturaExcursion = { ...LECTURA, temperatura_interna: 9.4, riesgo_efectivo: 'excursion_critica', excursion_confirmada: true } as LecturaTermica

  it('la regla independiente dice que la temperatura salió de 2–8 °C y el riesgo efectivo es la excursión crítica', () => {
    montar(excursion(), lecturaExcursion)
    expect(screen.getByText(/Regla independiente de temperatura/)).toHaveTextContent(
      'Regla independiente de temperatura: La temperatura salió del rango esperado de 2⁠–⁠8 °C.',
    )
    expect(screen.queryByText(/Sin excursión confirmada/)).not.toBeInTheDocument()
    expect(estadoRotulado()).toBe('excursion_critica')
  })

  it('la excursión no aparece como clase ni como probabilidad del modelo', () => {
    montar(excursion(), lecturaExcursion)
    // Clase del modelo: la suya (riesgo preventivo), no la excursión de la regla.
    const clase = screen.getByText('Nivel propuesto por el modelo').parentElement as HTMLElement
    expect(within(clase).getByText('Riesgo preventivo')).toBeInTheDocument()
    expect(within(clase).queryByText('Excursión crítica')).not.toBeInTheDocument()
    // Probabilidades: solo las dos clases del modelo, con sus valores.
    const probabilidades = screen.getByRole('heading', { name: 'Probabilidades del modelo' }).parentElement as HTMLElement
    expect(within(probabilidades).getByText('Normal')).toBeInTheDocument()
    expect(within(probabilidades).getByText('Riesgo preventivo')).toBeInTheDocument()
    expect(within(probabilidades).getByText('35.0 %')).toBeInTheDocument()
    expect(within(probabilidades).getByText('65.0 %')).toBeInTheDocument()
    expect(within(probabilidades).queryByText('Excursión crítica')).not.toBeInTheDocument()
    expect(within(probabilidades).getAllByText(/%$/)).toHaveLength(2)
  })

  it('conserva versión, vector de entrada y hora de la inferencia', () => {
    montar(excursion(), lecturaExcursion)
    expect(screen.getAllByText('p-1.0.0').length).toBeGreaterThan(0)
    const entrada = screen.getByRole('heading', { name: 'Datos de entrada del modelo' }).parentElement as HTMLElement
    expect(within(entrada).getByText('9.4')).toBeInTheDocument()
    expect(within(entrada).getByText('24.1')).toBeInTheDocument()
    const fecha = screen.getByText('Fecha de clasificación').parentElement as HTMLElement
    expect(fecha).not.toHaveTextContent('—')
  })
})

/**
 * Revisión R5 (HU-18 esc. 4 / HU-04 esc. 4): el panel muestra lo que el
 * backend declara (tipo de modelo, declaración del horizonte, clase del
 * modelo) y rotula el estado «no aplica sin puerta» del preventivo.
 */
describe('PanelEvidencia: contexto declarado de la inferencia (R5)', () => {
  it('muestra el tipo de modelo y «sin horizonte» declarado para el legado', () => {
    montar(aEvidencia(api({
      modelo_tipo: 'legado', horizonte_declaracion: 'sin_horizonte', horizonte_min: null,
      feature_schema_version: 'legado_termico_v1', clase_modelo: 'normal',
    })))
    expect(screen.getByTestId('modelo-tipo')).toHaveTextContent('Modelo legado (evalúa la lectura actual)')
    expect(screen.getByTestId('horizonte-modelo')).toHaveTextContent('Sin horizonte: el modelo legado evalúa la lectura actual')
    expect(screen.getByText('legado_termico_v1')).toBeInTheDocument()
  })

  it('«no consta» del preventivo no se presenta como «sin horizonte»', () => {
    montar(aEvidencia(api({ modelo_tipo: 'preventivo', horizonte_declaracion: 'no_consta', horizonte_min: null })))
    expect(screen.getByTestId('modelo-tipo')).toHaveTextContent('Modelo preventivo')
    expect(screen.getByTestId('horizonte-modelo')).toHaveTextContent('No consta')
  })

  it('la clase del modelo sale de `clase_modelo`, nunca de la excursión de la regla', () => {
    montar(aEvidencia(api({ clasificacion_final: 'excursion_critica', riesgo_efectivo: 'excursion_critica', clase_modelo: null })))
    expect(screen.getByTestId('clase-modelo')).toHaveTextContent('Sin clasificación')
    expect(screen.getByTestId('clase-modelo')).not.toHaveTextContent(/excursión/i)
  })

  it('con un backend anterior (sin `clase_modelo`) tampoco muestra excursión crítica como clase del modelo', () => {
    montar(aEvidencia(api({ clasificacion_final: 'excursion_critica', riesgo_efectivo: 'excursion_critica' })))
    expect(screen.getByTestId('clase-modelo')).toHaveTextContent('Sin clasificación')
    expect(screen.getByTestId('clase-modelo')).not.toHaveTextContent(/excursión/i)
  })

  it('rotula el estado NO_APLICA_SIN_PUERTA del nodo sin MC-38 y su motivo', () => {
    montar(aEvidencia(api({
      prediccion_preventiva: {
        modo: 'sombra', estado: 'NO_APLICA_SIN_PUERTA', clase: null, puntuacion: null, motivo: 'dispositivo_sin_mc38',
      },
    })))
    const bloque = within(screen.getByRole('region', { name: 'Predicción preventiva' }))
    expect(bloque.getByText('No aplica: el equipo no tiene sensor de puerta')).toBeInTheDocument()
    expect(bloque.getByText('El equipo no tiene sensor de puerta; el modelo lo necesita')).toBeInTheDocument()
  })
})

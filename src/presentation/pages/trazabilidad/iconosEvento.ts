import type { RegistroTrazabilidad } from '@/domain/entities/RegistroTrazabilidad'

type Traductor = (clave: string, opciones?: Record<string, unknown>) => string

/** Nombre legible del tipo de evento (sin icono: el texto basta). */
export function etiquetaEvento(tipo: string, t: Traductor): string {
  return t(`trazabilidad.eventos.${tipo}`, {
    defaultValue: tipo.replaceAll('_', ' ').toLocaleLowerCase().replace(/^\p{L}/u, (l) => l.toLocaleUpperCase()),
  })
}

const texto = (valor: unknown) => (typeof valor === 'string' || typeof valor === 'number' ? String(valor) : '')

/** Una línea con lo esencial del contenido del registro (subtítulo de la fila). */
export function resumenPayload(registro: RegistroTrazabilidad, t: Traductor): string {
  const p = registro.payload ?? {}
  const tipo = registro.tipo_evento
  if (tipo.startsWith('LECTURA')) {
    const temp = p.temperatura_interna
    const riesgo = p.riesgo_efectivo ?? p.nivel_riesgo
    if (typeof temp !== 'number') return ''
    return t('trazabilidad.resumenPayload.lectura', {
      temp: temp.toFixed(1),
      riesgo: typeof riesgo === 'string' ? t(`riesgo.${riesgo}`, { defaultValue: riesgo }) : '—',
    })
  }
  if (tipo.startsWith('ALERTA')) return texto(p.mensaje)
  if (tipo.startsWith('ACCION_CORRECTIVA')) return texto(p.descripcion)
  if (tipo === 'CONECTIVIDAD') return texto(p.estado)
  if (tipo === 'AUDITORIA' || tipo === 'AUDIT_LOG') {
    const accion = texto(p.accion)
    return accion ? t(`auditoria.eventos.${accion}`, { defaultValue: accion }) : ''
  }
  if (tipo === 'VERIFICACION_INTEGRIDAD') {
    const device = texto(p.device_id)
    if (!device) return ''
    return t('trazabilidad.resumenPayload.verificacion', {
      device,
      resultado: t(p.integra === false ? 'trazabilidad.segmento.resultadoRoto' : 'trazabilidad.segmento.resultadoIntegro'),
      n: texto(p.total_bloques_verificados) || '—',
    })
  }
  return ''
}

import type { RegistroTrazabilidad } from '@/domain/entities/RegistroTrazabilidad'

type Traductor = (clave: string, opciones?: Record<string, unknown>) => string

/** Nombre legible del tipo de evento (sin icono: el texto basta). */
export function etiquetaEvento(tipo: string, t: Traductor): string {
  return t(`trazabilidad.eventos.${tipo}`, {
    defaultValue: tipo.replaceAll('_', ' ').toLocaleLowerCase().replace(/^\p{L}/u, (l) => l.toLocaleUpperCase()),
  })
}

const texto = (valor: unknown) => (typeof valor === 'string' || typeof valor === 'number' ? String(valor) : '')

const numero = (valor: unknown) => (typeof valor === 'number' && Number.isFinite(valor) ? valor : null)

/**
 * Temperatura de la lectura que abrió cada alerta, para rotularla en la lista.
 * El eslabón ALERTA_TERMICA no la guarda; la lectura que la disparó se encadena
 * justo antes, en la misma cadena del equipo: `chain_seq` anterior o, sin él
 * (backend anterior, demo), el eslabón de lectura del mismo equipo
 * inmediatamente previo y con a lo sumo 2 s de diferencia.
 */
export function temperaturasDeAlertas(registros: readonly RegistroTrazabilidad[]): Map<string, number> {
  type ConSecuencia = RegistroTrazabilidad & { chain_seq?: number | null }
  const resultado = new Map<string, number>()
  const porSecuencia = new Map<string, RegistroTrazabilidad>()
  for (const r of registros as readonly ConSecuencia[]) {
    if (r.device_id && typeof r.chain_seq === 'number') porSecuencia.set(`${r.device_id}#${r.chain_seq}`, r)
  }
  const orden = [...registros].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))
  const ultimaLectura = new Map<string, RegistroTrazabilidad>()
  for (const r of orden as ConSecuencia[]) {
    const equipo = r.device_id ?? ''
    if (r.tipo_evento.startsWith('LECTURA')) {
      ultimaLectura.set(equipo, r)
      continue
    }
    if (r.tipo_evento !== 'ALERTA_TERMICA') continue
    const anterior =
      typeof r.chain_seq === 'number' ? porSecuencia.get(`${equipo}#${r.chain_seq - 1}`) : ultimaLectura.get(equipo)
    const cerca = anterior && Math.abs(Date.parse(r.timestamp) - Date.parse(anterior.timestamp)) <= 2000
    const temp = anterior?.tipo_evento.startsWith('LECTURA') && cerca ? numero(anterior.payload?.temperatura_interna) : null
    if (temp !== null) resultado.set(r.id, temp)
  }
  return resultado
}

/**
 * Una línea con lo esencial del contenido del registro (subtítulo de la fila).
 * Una alerta se rotula corta («Fuera de rango · 9.4 °C»): el texto del backend
 * forma parte del registro auditado y se muestra solo en su detalle.
 */
export function resumenPayload(registro: RegistroTrazabilidad, t: Traductor, temperatura?: number | null): string {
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
  if (tipo.startsWith('ALERTA')) {
    const nivel = texto(p.nivel_riesgo)
    if (!nivel) return ''
    const etiqueta = t(`riesgo.${nivel}`, { defaultValue: nivel })
    const temp = numero(p.temperatura_interna) ?? numero(p.temperatura_pico) ?? temperatura ?? null
    return temp === null ? etiqueta : t('trazabilidad.resumenPayload.alerta', { nivel: etiqueta, temp: temp.toFixed(1) })
  }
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

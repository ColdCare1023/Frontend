import { describe, expect, it } from 'vitest'

import { atencionVencida, type AlertaTermica } from '@/domain/entities/AlertaTermica'

const base: AlertaTermica = {
  id: 'a-1', reading_id: 'l-1', device_id: 'EQ-1', nivel_riesgo: 'excursion_critica', mensaje: '',
  revisada: false, revisada_por: null, created_at: '2026-11-01T12:00:00Z', estado: 'pendiente',
  reconocida_en: null, atendida_en: null,
}
const ahora = Date.parse('2026-11-01T12:31:00Z')

// HU-21 esc. 3: marca de alerta vencida, tolerante con backends que no la envían.
describe('atencionVencida', () => {
  it('usa el campo explícito del backend', () => {
    expect(atencionVencida({ ...base, atencion_vencida: true }, ahora)).toBe(true)
  })
  it('sin campos (backend anterior) no se da por vencida', () => {
    expect(atencionVencida(base, ahora)).toBe(false)
  })
  it('con la pestaña abierta, vence al pasar `atencion_vence_en` aunque el listado sea anterior', () => {
    const alerta = { ...base, atencion_vencida: false, atencion_vence_en: '2026-11-01T12:30:00Z' }
    expect(atencionVencida(alerta, ahora)).toBe(true)
    expect(atencionVencida(alerta, Date.parse('2026-11-01T12:29:00Z'))).toBe(false)
  })
  it('una alerta atendida nunca está vencida', () => {
    expect(atencionVencida({ ...base, estado: 'atendida', atencion_vencida: true, atencion_vence_en: '2026-11-01T12:30:00Z' }, ahora)).toBe(false)
  })
})

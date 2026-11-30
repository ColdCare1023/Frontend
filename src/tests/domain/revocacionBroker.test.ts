import { describe, expect, it } from 'vitest'

import { revocacionCompletaEnBroker, type RevocacionCredencial } from '@/domain/entities/Dispositivo'

const base: RevocacionCredencial = {
  device_id: 'FARM-01', revocada_en: '2026-11-30T10:00:00Z', credencial_broker_retirada: true, sesion_broker_cerrada: true,
}

// HU-44 esc. 3: no se informa éxito si el broker no confirmó la operación.
describe('revocacionCompletaEnBroker', () => {
  it('backend anterior (sin resultado_broker): decide con los campos de siempre', () => {
    expect(revocacionCompletaEnBroker(base)).toBe(true)
    expect(revocacionCompletaEnBroker({ ...base, sesion_broker_cerrada: false })).toBe(false)
  })
  it('con resultado_broker, solo «sincronizado» es éxito', () => {
    expect(revocacionCompletaEnBroker({ ...base, resultado_broker: 'sincronizado' })).toBe(true)
    expect(revocacionCompletaEnBroker({ ...base, resultado_broker: 'broker_pendiente', broker_pendiente: 'retirar' })).toBe(false)
    expect(revocacionCompletaEnBroker({ ...base, resultado_broker: 'error' })).toBe(false)
  })
})

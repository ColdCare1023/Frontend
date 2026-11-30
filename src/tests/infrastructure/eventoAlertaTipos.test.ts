import { describe, expect, it } from 'vitest'

import type { EventoAlerta } from '@/infrastructure/sse/sseClient'

/**
 * Revisión D6: `EventoAlerta` reúne cuatro eventos con cargas distintas. En
 * `alerta`, `episodio_actualizado` y `recuperacion` el payload es la LECTURA
 * (`LecturaResponse.model_dump`): su `id` es el de la lectura y el episodio
 * viaja en `episodio_alerta`. Solo en `alerta_actualizada` el `id` es el de la
 * alerta. El tipo debe obligar a distinguirlos: lo comprueba `npm run
 * typecheck` (las directivas `@ts-expect-error` fallan si el tipo deja pasar
 * el acceso).
 */
function idDeAlertaCambiada(evento: EventoAlerta): string | null {
  if (evento.tipo !== 'alerta_actualizada') {
    // @ts-expect-error el `id` de estos eventos es el de la lectura: el tipo no lo expone.
    void evento.id
    // @ts-expect-error el estado de la alerta solo llega en `alerta_actualizada`.
    void evento.estado
    return null
  }
  // Tras estrechar por `tipo`, id, estado, cambio y actor son obligatorios.
  const { id, estado, cambio, actor_id, timestamp }: { id: string; estado: string; cambio: string; actor_id: string; timestamp: string } = evento
  return [id, estado, cambio, actor_id, timestamp].every(Boolean) ? id : null
}

describe('EventoAlerta como unión discriminada por `tipo`', () => {
  it('solo da id de alerta en `alerta_actualizada`', () => {
    expect(idDeAlertaCambiada({
      tipo: 'alerta_actualizada', id: 'a-1', device_id: 'FARM-01', estado: 'atendida', cambio: 'atencion',
      actor_id: 'u-2', timestamp: '2026-11-29T03:00:00Z',
    })).toBe('a-1')
    expect(idDeAlertaCambiada({ tipo: 'alerta', device_id: 'FARM-01', temperatura_interna: 9.4 })).toBeNull()
  })
})

import { act, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { AccionCorrectiva, AlertaTermica } from '@/domain/entities/AlertaTermica'
import type { EventoAlerta, OyentesTiempoReal } from '@/infrastructure/sse/sseClient'
import { CronologiaAtencion } from '@/presentation/pages/alertas/CronologiaAtencion'

const oyentes = vi.hoisted(() => new Set<OyentesTiempoReal>())
vi.mock('@/infrastructure/sse/sseClient', () => ({
  suscribirseTiempoReal: (o: OyentesTiempoReal) => {
    oyentes.add(o)
    return () => oyentes.delete(o)
  },
}))

const emitir = (evento: EventoAlerta) => act(() => oyentes.forEach((o) => o.onAlerta?.(evento)))
const actualizada = (id: string, cambio: 'atencion' | 'rectificacion' = 'rectificacion'): EventoAlerta => ({
  tipo: 'alerta_actualizada', id, device_id: 'FARM-01', estado: 'atendida', cambio,
  actor_id: 'u-otra', timestamp: '2026-11-29T03:10:00Z',
})

const ALERTA: AlertaTermica = {
  id: 'al-1', reading_id: 'l-1', device_id: 'FARM-01', nivel_riesgo: 'excursion_critica', mensaje: 'Fuera de rango.',
  revisada: true, revisada_por: 'u-otra', created_at: '2026-11-29T02:57:00Z', estado: 'atendida',
  reconocida_en: '2026-11-29T03:00:00Z', atendida_en: '2026-11-29T03:00:00Z',
}
const ORIGINAL: AccionCorrectiva = {
  id: 'ac-1', alert_id: 'al-1', usuario_id: 'u-otra', usuario_nombre: 'María Técnica',
  descripcion: 'Traslado del lote a la reserva.', created_at: '2026-11-29T03:00:00Z', corrige_accion_id: null, vigente: true,
}
const RECTIFICADA: AccionCorrectiva = {
  id: 'ac-2', alert_id: 'al-1', usuario_id: 'u-otra', usuario_nombre: 'María Técnica',
  descripcion: 'Traslado del lote a la reserva B.', created_at: '2026-11-29T03:10:00Z', corrige_accion_id: 'ac-1',
  motivo_rectificacion: 'La reserva correcta es la B.', vigente: true,
}

/**
 * Revisión D6 (HU-23 esc. 3 / HU-28): la cronología abierta en este tablero
 * debe releerse cuando otra sesión rectifica o atiende ESA alerta; la fila de
 * /api/alertas no cambia al rectificar, así que solo el evento lo indica.
 */
describe('Cronología abierta ante cambios de otra sesión (D6)', () => {
  beforeEach(() => oyentes.clear())

  function montar(obtenerCiclo: (id: string) => Promise<AccionCorrectiva[]>) {
    render(
      <MemoryRouter>
        <CronologiaAtencion alerta={ALERTA} obtenerCiclo={obtenerCiclo} puedeRectificar={() => false} />
      </MemoryRouter>,
    )
  }

  it('relee el ciclo cuando otra sesión rectifica la acción de esta alerta', async () => {
    let ciclo = [ORIGINAL]
    const obtenerCiclo = vi.fn(async () => ciclo)
    montar(obtenerCiclo)
    expect(await screen.findByText('Traslado del lote a la reserva.')).toBeVisible()

    ciclo = [{ ...ORIGINAL, vigente: false, rectificada_por_id: 'ac-2' }, RECTIFICADA]
    emitir(actualizada('al-1'))

    expect(await screen.findByText('Traslado del lote a la reserva B.')).toBeVisible()
    expect(obtenerCiclo).toHaveBeenCalledTimes(2)
  })

  it('no relee por cambios de otra alerta ni por eventos de lectura', async () => {
    const obtenerCiclo = vi.fn(async () => [ORIGINAL])
    montar(obtenerCiclo)
    await screen.findByText('Traslado del lote a la reserva.')

    emitir(actualizada('al-9'))
    emitir({ tipo: 'alerta', device_id: 'FARM-01', temperatura_interna: 9.4 })

    await act(async () => {})
    expect(obtenerCiclo).toHaveBeenCalledTimes(1)
  })

  it('una relectura antigua que responde tarde no pisa la más reciente', async () => {
    const respuestas: ((ciclo: AccionCorrectiva[]) => void)[] = []
    const obtenerCiclo = vi.fn(() => new Promise<AccionCorrectiva[]>((resolver) => respuestas.push(resolver)))
    montar(obtenerCiclo)
    act(() => respuestas[0]([ORIGINAL]))
    await screen.findByText('Traslado del lote a la reserva.')

    emitir(actualizada('al-1', 'atencion'))
    emitir(actualizada('al-1'))
    await waitFor(() => expect(respuestas).toHaveLength(3))
    // La segunda (más reciente) llega antes que la primera.
    await act(async () => respuestas[2]([{ ...ORIGINAL, vigente: false }, RECTIFICADA]))
    await act(async () => respuestas[1]([ORIGINAL]))

    expect(screen.getByText('Traslado del lote a la reserva B.')).toBeVisible()
  })
})

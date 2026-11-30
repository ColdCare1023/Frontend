import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { LecturaTermica } from '@/domain/entities/LecturaTermica'

const useMonitoreoTermico = vi.hoisted(() => vi.fn())
const useSerieTermica = vi.hoisted(() => vi.fn((_deviceId: string | null, _horas: number) => ({ serie: null, estado: 'no_disponible', recargar: () => {} })))
vi.mock('@/application/hooks/useMonitoreoTermico', () => ({ useMonitoreoTermico }))
vi.mock('@/application/hooks/useSerieTermica', () => ({ useSerieTermica }))
vi.mock('@/application/hooks/useEstadoOperativo', () => ({ useEstadoOperativo: () => ({ equipos: [], consultar: async () => {} }) }))
vi.mock('@/infrastructure/charts/EChartWrapper', () => ({ EChartWrapper: () => <div data-testid="grafica" /> }))
// El panel de filtros (HU-36) se sustituye por uno que usa el enlace que le da el tablero.
vi.mock('@/presentation/pages/dashboard/ConsultasFarmacia', () => ({
  ConsultasFarmacia: ({ rangoCurva }: { rangoCurva?: { horas: number; opciones: readonly number[]; onCambiar: (horas: number) => void } }) =>
    rangoCurva ? (
      <div role="group" aria-label="Panel de filtros de prueba">
        <output>{rangoCurva.horas}</output>
        {rangoCurva.opciones.map((horas) => (
          <button key={horas} type="button" onClick={() => rangoCurva.onCambiar(horas)}>{`Curva ${horas} h`}</button>
        ))}
      </div>
    ) : null,
}))

import { DashboardPage } from '@/presentation/pages/DashboardPage'

const LECTURA = {
  id: 'l-1',
  device_id: 'FARM-01-CDL',
  timestamp: new Date().toISOString(),
  temperatura_interna: 4.5,
  temperatura_ambiental: 5.2,
  humedad_ambiental: 62,
  apertura_refrigerador: false,
  duracion_apertura_segundos: 0,
  estado_conectividad: 'online',
  nivel_riesgo: 'normal',
  riesgo_efectivo: 'normal',
  excursion_confirmada: false,
} as LecturaTermica

function montar() {
  useMonitoreoTermico.mockReturnValue({ ultima: LECTURA, serie: [LECTURA], sseConectado: true })
  render(<MemoryRouter><DashboardPage /></MemoryRouter>)
}

function segmentoActivo(): string | null | undefined {
  const grupo = screen.getByRole('group', { name: 'Rango de la curva térmica' })
  return within(grupo).getAllByRole('button').find((b) => b.getAttribute('aria-pressed') === 'true')?.textContent
}

/** HU-31 esc. 4: 24 h por defecto, con opción de cambiar el rango desde el panel de filtros (HU-36). */
describe('Dashboard — rango de la curva (HU-31 esc. 4)', () => {
  beforeEach(() => {
    useMonitoreoTermico.mockReset()
    useSerieTermica.mockClear()
  })

  it('sin configurar un rango, la curva abre con las últimas 24 h', () => {
    montar()
    expect(useMonitoreoTermico.mock.calls[0][0]).toBe(24)
    expect(useSerieTermica.mock.calls[0][1]).toBe(24)
    expect(segmentoActivo()).toBe('24 h')
    expect(within(screen.getByRole('group', { name: 'Panel de filtros de prueba' })).getByRole('status')).toHaveTextContent('24')
  })

  it('el panel de filtros cambia el rango de la misma curva', async () => {
    montar()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Curva 168 h' }))
    expect(useMonitoreoTermico.mock.lastCall?.[0]).toBe(168)
    expect(useSerieTermica.mock.lastCall?.[1]).toBe(168)
    expect(segmentoActivo()).toBe('7 d')
  })
})

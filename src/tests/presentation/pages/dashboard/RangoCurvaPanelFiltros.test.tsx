import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { LecturaTermica } from '@/domain/entities/LecturaTermica'

const useMonitoreoTermico = vi.hoisted(() => vi.fn())
const useSerieTermica = vi.hoisted(() => vi.fn((_deviceId: string | null, _horas: number, _periodo?: { desde: string; hasta: string | null } | null) => ({ serie: null, estado: 'no_disponible', recargar: () => {} })))
vi.mock('@/application/hooks/useMonitoreoTermico', () => ({ useMonitoreoTermico }))
vi.mock('@/application/hooks/useSerieTermica', () => ({ useSerieTermica }))
vi.mock('@/application/hooks/useEstadoOperativo', () => ({ useEstadoOperativo: () => ({ equipos: [], consultar: async () => {} }) }))
vi.mock('@/infrastructure/charts/EChartWrapper', () => ({ EChartWrapper: () => <div data-testid="grafica" /> }))
// El panel de filtros (HU-36) se sustituye por uno que usa el enlace que le da el tablero.
vi.mock('@/presentation/pages/dashboard/ConsultasFarmacia', () => ({
  ConsultasFarmacia: ({ rangoCurva }: {
    rangoCurva?: {
      horas: number
      opciones: readonly number[]
      onCambiar: (horas: number) => void
      periodo?: { desde: string; hasta: string | null } | null
      onCambiarPeriodo?: (periodo: { desde: string; hasta: string | null } | null) => void
    }
  }) =>
    rangoCurva ? (
      <div role="group" aria-label="Panel de filtros de prueba">
        <output>{rangoCurva.horas}</output>
        {rangoCurva.opciones.map((horas) => (
          <button key={horas} type="button" onClick={() => rangoCurva.onCambiar(horas)}>{`Curva ${horas} h`}</button>
        ))}
        <button type="button" onClick={() => rangoCurva.onCambiarPeriodo?.({ desde: '2026-11-10T13:00:00.000Z', hasta: '2026-11-12T01:00:00.000Z' })}>Aplicar fechas</button>
        <button type="button" onClick={() => rangoCurva.onCambiarPeriodo?.({ desde: '2026-11-10T13:00:00.000Z', hasta: null })}>Aplicar solo desde</button>
        <button type="button" onClick={() => rangoCurva.onCambiarPeriodo?.(null)}>Quitar fechas</button>
        <span data-testid="periodo-panel">{rangoCurva.periodo ? `${rangoCurva.periodo.desde}|${rangoCurva.periodo.hasta}` : 'sin periodo'}</span>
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

  /**
   * HU-31 esc. 4: «con opción de ampliar o modificar el rango mediante el panel
   * de filtros (HU-36)». Las fechas del panel (no solo los atajos) mueven la
   * misma curva; los atajos 1 h / 24 h / 7 d siguen y vuelven a la ventana móvil.
   */
  it('las fechas del panel de filtros mueven la curva al periodo elegido', async () => {
    montar()
    expect(useMonitoreoTermico.mock.lastCall?.[2] ?? null).toBeNull()
    expect(useSerieTermica.mock.lastCall?.[2] ?? null).toBeNull()

    await userEvent.setup().click(screen.getByRole('button', { name: 'Aplicar fechas' }))
    const periodo = { desde: '2026-11-10T13:00:00.000Z', hasta: '2026-11-12T01:00:00.000Z' }
    expect(useMonitoreoTermico.mock.lastCall?.[2]).toEqual(periodo)
    expect(useSerieTermica.mock.lastCall?.[2]).toEqual(periodo)
    // Ningún atajo queda marcado: la curva muestra el periodo del filtro, y lo dice.
    expect(segmentoActivo()).toBeUndefined()
    expect(screen.getByTestId('periodo-curva')).toHaveTextContent(/^Periodo del filtro: /)
    expect(screen.getByTestId('periodo-panel')).toHaveTextContent(`${periodo.desde}|${periodo.hasta}`)
  })

  it('con solo «Desde» la curva dice que llega hasta ahora (periodo abierto, no congelado)', async () => {
    montar()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Aplicar solo desde' }))
    expect(useMonitoreoTermico.mock.lastCall?.[2]).toEqual({ desde: '2026-11-10T13:00:00.000Z', hasta: null })
    expect(useSerieTermica.mock.lastCall?.[2]).toEqual({ desde: '2026-11-10T13:00:00.000Z', hasta: null })
    expect(screen.getByTestId('periodo-curva')).toHaveTextContent(/^Periodo del filtro: desde .+ hasta ahora$/)
  })

  it('un atajo de la curva (24 h) descarta las fechas del filtro y vuelve a la ventana móvil', async () => {
    montar()
    const usuario = userEvent.setup()
    await usuario.click(screen.getByRole('button', { name: 'Aplicar fechas' }))
    await usuario.click(within(screen.getByRole('group', { name: 'Rango de la curva térmica' })).getByRole('button', { name: '7 d' }))
    expect(useMonitoreoTermico.mock.lastCall?.[0]).toBe(168)
    expect(useMonitoreoTermico.mock.lastCall?.[2]).toBeNull()
    expect(useSerieTermica.mock.lastCall?.[2]).toBeNull()
    expect(segmentoActivo()).toBe('7 d')
    expect(screen.queryByTestId('periodo-curva')).not.toBeInTheDocument()
  })

  it('quitar las fechas en el panel devuelve la curva a su ventana (24 h por defecto)', async () => {
    montar()
    const usuario = userEvent.setup()
    await usuario.click(screen.getByRole('button', { name: 'Aplicar fechas' }))
    await usuario.click(screen.getByRole('button', { name: 'Quitar fechas' }))
    expect(useMonitoreoTermico.mock.lastCall?.[0]).toBe(24)
    expect(useMonitoreoTermico.mock.lastCall?.[2]).toBeNull()
    expect(segmentoActivo()).toBe('24 h')
  })
})


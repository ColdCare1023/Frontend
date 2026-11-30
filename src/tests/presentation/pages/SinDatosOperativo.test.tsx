/**
 * HU-54 esc. 4: «Dado que el dispositivo está en estado SIN_DATOS, cuando se
 * muestra el riesgo del equipo, entonces el sistema no lo clasifica como
 * normal ni atribuye el evento al Random Forest; la condición se presenta como
 * alerta operativa independiente».
 *
 * Caso exigente: el backend ya declaró SIN_DATOS, pero la última lectura que
 * conoce el navegador fue NORMAL y aún no supera el umbral local (25 s de 30 s).
 * - Dashboard: «Sin datos recientes», nunca «Normal», y la línea de estado lo
 *   presenta como condición operativa (no como alerta térmica).
 * - Dispositivos (hook y apiClient reales, backend simulado con su contrato:
 *   `GET /api/dispositivos` sin estado operativo y `/estado-operativo` con él):
 *   la fila dice «Sin datos desde …» y la tira cuenta 1 en «Sin datos».
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import type { AxiosRequestConfig } from 'axios'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useEstadoVivoStore } from '@/application/stores/estadoVivoStore'
import type { LecturaTermica } from '@/domain/entities/LecturaTermica'
import { fechaHora } from '@/lib/formato'

const useMonitoreoTermico = vi.hoisted(() => vi.fn())
const equiposOperativos = vi.hoisted(() => ({ lista: [] as unknown[] }))
vi.mock('@/application/hooks/useMonitoreoTermico', () => ({ useMonitoreoTermico }))
vi.mock('@/application/hooks/useSerieTermica', () => ({
  useSerieTermica: () => ({ serie: null, estado: 'no_disponible', recargar: () => {} }),
}))
vi.mock('@/application/hooks/useEstadoOperativo', () => ({
  useEstadoOperativo: () => ({ equipos: equiposOperativos.lista, consultar: async () => {} }),
}))
vi.mock('@/infrastructure/sse/sseClient', () => ({
  suscribirseTiempoReal: () => () => {},
  suscribirseLecturas: () => () => {},
}))
vi.mock('@/infrastructure/charts/EChartWrapper', () => ({ EChartWrapper: () => <div data-testid="grafica" /> }))

import { DashboardPage } from '@/presentation/pages/DashboardPage'
import { DispositivosLayout } from '@/presentation/pages/dispositivos/DispositivosLayout'
import { ListaDispositivosPage } from '@/presentation/pages/dispositivos/ListaDispositivosPage'
import { instalarAdaptadorFalso } from '../../ayudas'

const HACE_25_S = () => new Date(Date.now() - 25_000).toISOString()
const ULTIMO_REPORTE = () => new Date(Date.now() - 25_000).toISOString()

function lecturaNormal(timestamp: string): LecturaTermica {
  return {
    id: 'l-1',
    device_id: 'FARM-02',
    timestamp,
    temperatura_interna: 4.8,
    temperatura_ambiental: 21,
    humedad_ambiental: 55,
    apertura_refrigerador: false,
    duracion_apertura_segundos: 0,
    estado_conectividad: 'online',
    nivel_riesgo: 'normal',
    riesgo_efectivo: 'normal',
    excursion_confirmada: false,
    confianza_ia: 0.97,
    modelo_version: '1.0.0',
    origen_clasificacion: 'random_forest',
    estado_inferencia: 'completada',
    motivo_no_inferencia: null,
  }
}

function estadoSinDatos(ultimoReporte: string) {
  return {
    id: 'FARM-02',
    nombre: 'Vacunas',
    ubicacion: 'Botica',
    estado_conectividad: 'online',
    activo: true,
    firmware_version: '1.2.0',
    ultimo_reporte_en: ultimoReporte,
    intervalo_reporte_segundos: 10,
    umbral_sin_datos_segundos: 30,
    estado_operativo: 'SIN_DATOS',
    sensores: [],
    incidencias_operativas: [{ tipo: 'SIN_DATOS', abierto_en: ultimoReporte }],
  }
}

describe('HU-54 esc. 4: equipo en SIN_DATOS con su última lectura normal', () => {
  let adaptador: ReturnType<typeof instalarAdaptadorFalso>

  beforeEach(() => {
    useMonitoreoTermico.mockReset()
    useEstadoVivoStore.setState({ ultimas: {} })
  })
  afterEach(() => adaptador?.restaurar())

  it('dashboard: «Sin datos recientes», no «Normal», y la línea lo presenta como condición operativa', async () => {
    adaptador = instalarAdaptadorFalso(() => ({ data: [] }))
    const timestamp = HACE_25_S()
    equiposOperativos.lista = [estadoSinDatos(ULTIMO_REPORTE())]
    useMonitoreoTermico.mockReturnValue({ ultima: lecturaNormal(timestamp), serie: [lecturaNormal(timestamp)], sseConectado: true })
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)

    const celda = within(screen.getByTestId('celda-lectura'))
    expect(celda.getByText('Sin datos recientes')).toBeInTheDocument()
    expect(celda.queryByText('Normal')).not.toBeInTheDocument()
    expect(celda.queryByTestId('valor-actual')).not.toBeInTheDocument()
    // Condición operativa propia, que lleva al equipo; no es una alerta térmica ni del modelo.
    const linea = await screen.findByRole('button', { name: /Vacunas sin datos desde/ })
    expect(linea).toHaveTextContent('Ver equipo')
    expect(screen.queryByText(/alertas? sin atender ·/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Random Forest/i)).not.toBeInTheDocument()
  })

  it('Dispositivos: la fila dice «Sin datos desde …» y la tira lo cuenta', async () => {
    const ultimoReporte = ULTIMO_REPORTE()
    adaptador = instalarAdaptadorFalso((config: AxiosRequestConfig) => {
      if (config.url === '/api/dispositivos') {
        // DispositivoResponse: sin estado operativo.
        return { data: [
          { id: 'FARM-01', nombre: 'Insulinas', ubicacion: 'Botica', estado_conectividad: 'online', activo: true, firmware_version: '1.2.0', intervalo_reporte_segundos: 10 },
          { id: 'FARM-02', nombre: 'Vacunas', ubicacion: 'Botica', estado_conectividad: 'online', activo: true, firmware_version: '1.2.0', intervalo_reporte_segundos: 10 },
        ] }
      }
      if (config.url === '/api/dispositivos/estado-operativo') {
        return { data: [
          { ...estadoSinDatos(new Date().toISOString()), id: 'FARM-01', nombre: 'Insulinas', estado_operativo: 'OPERATIVO', incidencias_operativas: [] },
          estadoSinDatos(ultimoReporte),
        ] }
      }
      return { data: [] }
    })
    // Lo último que llegó en vivo de FARM-02 fue una lectura normal.
    useEstadoVivoStore.setState({
      ultimas: { 'FARM-02': { temperatura: 4.8, riesgo: 'normal', estadoRiesgo: 'normal', timestamp: HACE_25_S() } },
    })
    render(
      <MemoryRouter initialEntries={['/dispositivos']}>
        <Routes>
          <Route path="/dispositivos" element={<DispositivosLayout />}>
            <Route index element={<ListaDispositivosPage />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    )

    // Estado de cada fila: el texto que describe al enlace del equipo (aria-describedby).
    await screen.findByRole('link', { name: /^Vacunas/ })
    const estadoDe = (id: string) => document.getElementById(`eq-${id}-estado`) as HTMLElement
    await waitFor(() => expect(estadoDe('FARM-02')).toHaveTextContent(`Sin datos desde ${fechaHora(ultimoReporte)}`.replace(/\s+/g, ' ')))
    expect(estadoDe('FARM-02')).not.toHaveTextContent('En rango')
    expect(estadoDe('FARM-01')).toHaveTextContent('En rango')

    // Tira de estado: el segmento «Sin datos» cuenta 1, con su tono propio.
    const segmento = (await screen.findAllByText('Sin datos', { selector: 'dt' }))[0].parentElement as HTMLElement
    expect(segmento).toHaveAttribute('data-tono', 'sinDatos')
    expect(within(segmento).getByText('1')).toBeInTheDocument()
    expect(screen.getByText(/1 de 2 equipos sin datos/)).toBeInTheDocument()
  })
})

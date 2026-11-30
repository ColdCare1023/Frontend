/**
 * HU-30 esc. 2: «Dado que se aproxima valid_until dentro del margen de aviso
 * configurado, cuando el sistema evalúa la vigencia, entonces muestra una
 * advertencia operativa diferenciada de las alertas térmicas».
 *
 * El tablero se monta con el `apiClient` real y un adaptador falso: las
 * alertas pendientes responden vacías (no hay alerta térmica) y el equipo
 * tiene `fecha_proxima_calibracion` dentro de su margen. Se comprueba la
 * advertencia en la línea de estado (LineaEstado) y en la celda Equipo
 * (CeldaEquipo), y que no aparece nada propio de una alerta térmica.
 */
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Dispositivo } from '@/domain/entities/Dispositivo'
import type { LecturaTermica } from '@/domain/entities/LecturaTermica'
import { fechaDia } from '@/lib/formato'

const equiposOperativos = vi.hoisted(() => ({ lista: [] as unknown[] }))
const useMonitoreoTermico = vi.hoisted(() => vi.fn())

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
vi.mock('@/infrastructure/charts/EChartWrapper', () => ({
  EChartWrapper: () => <div data-testid="grafica" />,
}))

import { DashboardPage } from '@/presentation/pages/DashboardPage'
import { instalarAdaptadorFalso } from '../../../ayudas'

/** Fecha local AAAA-MM-DD a `dias` de hoy (el cálculo de vigencia usa el día local). */
function enDias(dias: number): string {
  const d = new Date()
  d.setDate(d.getDate() + dias)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function equipo(over: Partial<Dispositivo> = {}): Partial<Dispositivo> {
  return {
    id: 'FARM-01-CDL',
    nombre: 'Vacunas',
    estado_conectividad: 'online',
    estado_operativo: 'OPERATIVO',
    ultimo_reporte_en: new Date().toISOString(),
    fecha_proxima_calibracion: enDias(10),
    margen_aviso_calibracion_dias: 30,
    ...over,
  }
}

function lectura(): LecturaTermica {
  return {
    id: 'l-1',
    device_id: 'FARM-01-CDL',
    timestamp: new Date().toISOString(),
    temperatura_ambiental: 21,
    humedad_ambiental: 55,
    temperatura_interna: 4.6,
    apertura_refrigerador: false,
    duracion_apertura_segundos: 0,
    estado_conectividad: 'online',
    nivel_riesgo: 'normal',
    excursion_confirmada: false,
    riesgo_efectivo: 'normal',
    confianza_ia: 0.97,
    modelo_version: '1.0.0',
    origen_clasificacion: 'random_forest',
    estado_inferencia: 'completada',
    motivo_no_inferencia: null,
  }
}

function celdaCalibracion(): HTMLElement {
  const titulo = screen.getByText('Calibración', { selector: 'dt span' })
  return titulo.closest('div') as HTMLElement
}

describe('HU-30 esc. 2: calibración por vencer, advertencia operativa sin alerta térmica', () => {
  let adaptador: ReturnType<typeof instalarAdaptadorFalso>

  beforeEach(() => {
    useMonitoreoTermico.mockReturnValue({ ultima: lectura(), serie: [lectura()], sseConectado: true })
    // Sin alertas pendientes ni reconocidas: lo único que hay es la calibración.
    adaptador = instalarAdaptadorFalso(() => ({ data: [] }))
  })
  afterEach(() => adaptador.restaurar())

  function montar() {
    return render(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>,
    )
  }

  it('dentro del margen: «Calibración por vencer» en la línea de estado y en la celda Equipo, con su fecha', async () => {
    equiposOperativos.lista = [equipo()]
    montar()
    const fecha = fechaDia(enDias(10))

    // LineaEstado: frase propia de la calibración, que lleva al equipo (no a las alertas).
    const linea = await screen.findByRole('button', { name: new RegExp(`Calibración por vencer: Vacunas · ${fecha.replace(/[/.]/g, '\\$&')}`) })
    expect(linea).toHaveTextContent('Ver equipo')
    expect(linea).not.toHaveTextContent('Revisar alertas')
    expect(linea.getAttribute('href')).toBeNull()

    // CeldaEquipo: la fila «Calibración» avisa del vencimiento próximo con su fecha.
    const celda = celdaCalibracion()
    const aviso = within(celda).getByRole('status')
    expect(aviso).toHaveTextContent(`Calibración por vencer · ${fecha}`)
    expect(aviso.className).toMatch(/text-warning-700/)
    expect(within(celda).queryByText('Vigente')).not.toBeInTheDocument()
  })

  it('no crea ni muestra una alerta térmica: sin enlace a la bandeja, sin conteo de alertas y sin peticiones de escritura', async () => {
    equiposOperativos.lista = [equipo()]
    montar()
    await screen.findByRole('button', { name: /Calibración por vencer/ })

    expect(screen.queryByRole('link', { name: /alertas? sin atender/ })).not.toBeInTheDocument()
    // La bandeja de alertas térmicas sigue vacía mientras la línea avisa de la calibración.
    expect(screen.getByText('No hay alertas sin atender.')).toBeInTheDocument()
    expect(screen.queryByText(/^\d+ alertas? sin atender/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Atender' })).not.toBeInTheDocument()
    // El frontend solo consultó: ninguna alerta se registró por la calibración.
    expect(adaptador.peticiones.filter((p) => p.method !== 'get')).toEqual([])
    expect(adaptador.peticiones.some((p) => p.url === '/api/alertas')).toBe(true)
  })

  it('fuera del margen la calibración figura vigente y la línea no avisa', async () => {
    equiposOperativos.lista = [equipo({ fecha_proxima_calibracion: enDias(45), margen_aviso_calibracion_dias: 30 })]
    montar()

    expect(await screen.findByText(/Todo en orden/)).toBeInTheDocument()
    expect(screen.queryByText(/Calibración por vencer/)).not.toBeInTheDocument()
    expect(within(celdaCalibracion()).getByText('Vigente')).toBeInTheDocument()
  })

  it('el margen configurado manda: a 10 días con margen de 7 aún no avisa', async () => {
    equiposOperativos.lista = [equipo({ margen_aviso_calibracion_dias: 7 })]
    montar()

    expect(await screen.findByText(/Todo en orden/)).toBeInTheDocument()
    expect(screen.queryByText(/Calibración por vencer/)).not.toBeInTheDocument()
  })
})

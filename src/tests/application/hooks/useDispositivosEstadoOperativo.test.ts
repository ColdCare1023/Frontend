import { renderHook, waitFor } from '@testing-library/react'
import type { AxiosRequestConfig } from 'axios'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/infrastructure/sse/sseClient', () => ({ suscribirseTiempoReal: () => () => {} }))

import { useDispositivos } from '@/application/hooks/useDispositivos'
import type { Dispositivo } from '@/domain/entities/Dispositivo'
import { estadoVisualEquipo, resumenFlota } from '@/presentation/pages/dispositivos/estadoEquipo'
import { existeRuta } from '../../contrato/validarOpenApi'
import { instalarAdaptadorFalso } from '../../ayudas'

/** Lo que entrega de verdad `GET /api/dispositivos` (DispositivoResponse): sin estado operativo. */
function ficha(id: string, over: Partial<Dispositivo> = {}): Partial<Dispositivo> {
  return {
    id,
    nombre: `Refrigerador ${id}`,
    ubicacion: 'Botica',
    estado_conectividad: 'online',
    activo: true,
    firmware_version: '1.2.0',
    intervalo_reporte_segundos: 10,
    ...over,
  }
}

const SIN_DATOS = {
  id: 'FARM-02',
  nombre: 'Refrigerador FARM-02',
  ubicacion: 'Botica',
  estado_conectividad: 'online',
  activo: true,
  firmware_version: '1.2.0',
  ultimo_reporte_en: '2026-11-29T10:00:00Z',
  intervalo_reporte_segundos: 10,
  umbral_sin_datos_segundos: 30,
  estado_operativo: 'SIN_DATOS',
  sensores: [],
  incidencias_operativas: [{ tipo: 'SIN_DATOS', abierto_en: '2026-11-29T10:00:30Z' }],
}

const esGet = (config: AxiosRequestConfig, url: string) => (config.method ?? 'get') === 'get' && config.url === url

/**
 * HU-54 esc. 4: la lista de Dispositivos se arma con `GET /api/dispositivos`,
 * que no trae `estado_operativo`. Sin combinarla con
 * `/api/dispositivos/estado-operativo` (como el dashboard), un equipo en
 * SIN_DATOS cuya última lectura era normal se veía «Normal» y la cifra «Sin
 * datos» de la tira contaba 0.
 */
describe('useDispositivos — estado operativo (HU-54 esc. 4)', () => {
  let adaptador: ReturnType<typeof instalarAdaptadorFalso>
  afterEach(() => adaptador?.restaurar())

  it('combina el estado operativo del backend: el equipo en SIN_DATOS se ve y se cuenta como tal', async () => {
    adaptador = instalarAdaptadorFalso((config) => {
      if (esGet(config, '/api/dispositivos')) return { data: [ficha('FARM-01'), ficha('FARM-02')] }
      if (esGet(config, '/api/dispositivos/estado-operativo')) return { data: [{ ...SIN_DATOS, id: 'FARM-01', estado_operativo: 'OPERATIVO', incidencias_operativas: [] }, SIN_DATOS] }
      return { data: [] }
    })
    const { result } = renderHook(() => useDispositivos())
    await waitFor(() => expect(result.current.cargando).toBe(false))

    const peticion = adaptador.peticiones.find((p) => p.url === '/api/dispositivos/estado-operativo')
    expect(peticion?.params).toEqual({ todos: true })
    expect(existeRuta('get', '/api/dispositivos/estado-operativo')).toBe(true)

    const equipo = result.current.dispositivos.find((d) => d.id === 'FARM-02')!
    expect(equipo.estado_operativo).toBe('SIN_DATOS')
    expect(equipo.ultimo_reporte_en).toBe('2026-11-29T10:00:00Z')
    expect(equipo.umbral_sin_datos_segundos).toBe(30)
    expect(equipo.incidencias_operativas).toHaveLength(1)
    // Sin lectura en vivo, el equipo no cae en «normal».
    expect(estadoVisualEquipo(equipo, null)).toBe('sin_datos')
    expect(resumenFlota(result.current.dispositivos).sinDatos).toBe(1)
    // Lo que solo trae la ficha completa se conserva.
    expect(equipo.firmware_version).toBe('1.2.0')
    expect(result.current.dispositivos.find((d) => d.id === 'FARM-01')?.estado_operativo).toBe('OPERATIVO')
  })

  it('un equipo dado de baja (no está en el estado operativo) queda como lo entrega la ficha', async () => {
    adaptador = instalarAdaptadorFalso((config) => {
      if (esGet(config, '/api/dispositivos')) return { data: [ficha('FARM-02'), ficha('FARM-09', { activo: false })] }
      if (esGet(config, '/api/dispositivos/estado-operativo')) return { data: [SIN_DATOS] }
      return { data: [] }
    })
    const { result } = renderHook(() => useDispositivos())
    await waitFor(() => expect(result.current.cargando).toBe(false))

    const baja = result.current.dispositivos.find((d) => d.id === 'FARM-09')!
    expect(baja.estado_operativo).toBeUndefined()
    expect(estadoVisualEquipo(baja, null)).toBe('baja')
  })

  it('si el estado operativo no responde, la lista se muestra igual y sin error', async () => {
    adaptador = instalarAdaptadorFalso((config) => {
      if (esGet(config, '/api/dispositivos')) return { data: [ficha('FARM-02')] }
      if (esGet(config, '/api/dispositivos/estado-operativo')) return { status: 500 }
      return { data: [] }
    })
    const { result } = renderHook(() => useDispositivos())
    await waitFor(() => expect(result.current.cargando).toBe(false))

    expect(result.current.errorCarga).toBe(false)
    expect(result.current.dispositivos.map((d) => d.id)).toEqual(['FARM-02'])
    expect(result.current.dispositivos[0].estado_operativo).toBeUndefined()
  })
})

/**
 * HU-51 esc. 1: «la descripción del punto de medición queda asociada al
 * device_id y visible en su ficha».
 *
 * A diferencia de Dispositivos.test.tsx (que simula `useDispositivos`), aquí
 * la ficha usa el hook real y el `apiClient` real con un adaptador falso que
 * guarda el estado como lo haría el backend: el PATCH de `/instalacion`
 * cambia la ubicación y el siguiente `GET /api/dispositivos` la devuelve.
 * Así se comprueba que la ficha muestra lo que el backend tiene guardado y
 * que sigue ahí al volver a abrirla (recarga).
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { AxiosRequestConfig } from 'axios'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Dispositivo } from '@/domain/entities/Dispositivo'

vi.mock('@/infrastructure/sse/sseClient', () => ({
  suscribirseTiempoReal: () => () => {},
  suscribirseLecturas: () => () => {},
}))

import { DetalleDispositivoPage } from '@/presentation/pages/dispositivos/DetalleDispositivoPage'
import { DispositivosLayout } from '@/presentation/pages/dispositivos/DispositivosLayout'
import { instalarAdaptadorFalso } from '../../../ayudas'

function ficha(over: Partial<Dispositivo> = {}): Dispositivo {
  return {
    id: 'FARM-01-CDL',
    nombre: 'Refrigerador principal',
    ubicacion: 'Sala 1',
    estado_conectividad: 'online',
    activo: true,
    firmware_version: '1.0.0',
    motivo_baja: null,
    descripcion_baja: null,
    dado_de_baja_en: null,
    reemplaza_a_device_id: null,
    fecha_ultima_calibracion: '2026-05-12',
    numero_certificado_calibracion: 'CAL-1',
    fecha_proxima_calibracion: '2030-05-12',
    observaciones_calibracion: null,
    fecha_instalacion: '2026-11-01',
    instalado_por: null,
    observaciones_instalacion: null,
    responsable_nombre: null,
    responsable_email: null,
    responsable_telefono: null,
    ...over,
  }
}

/** Backend en memoria: solo lo necesario para la ficha y el PATCH de instalación. */
function backendEnMemoria(inicial: Dispositivo) {
  let guardado = { ...inicial }
  const adaptador = instalarAdaptadorFalso((config: AxiosRequestConfig) => {
    const url = config.url ?? ''
    if (config.method === 'patch' && url === `/api/dispositivos/${guardado.id}/instalacion`) {
      const cuerpo = JSON.parse(config.data as string) as { ubicacion: string | null; fecha_instalacion: string | null; observaciones: string | null }
      guardado = {
        ...guardado,
        ubicacion: cuerpo.ubicacion ?? '',
        fecha_instalacion: cuerpo.fecha_instalacion,
        observaciones_instalacion: cuerpo.observaciones,
      }
      return { data: guardado }
    }
    if (url === '/api/dispositivos') return { data: [guardado] }
    return { data: [] }
  })
  return { adaptador, guardado: () => guardado }
}

function abrirFicha() {
  return render(
    <MemoryRouter initialEntries={['/dispositivos/FARM-01-CDL?tab=ubicacion']}>
      <Routes>
        <Route path="/dispositivos" element={<DispositivosLayout />}>
          <Route path=":deviceId" element={<DetalleDispositivoPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  )
}

/** Valor del dato «Ubicación» de la tarjeta de instalación (no el del encabezado). */
async function ubicacionEnLaFicha(): Promise<HTMLElement> {
  const editar = await screen.findByRole('button', { name: 'Editar ubicación de FARM-01-CDL' })
  const dl = (editar.closest('section') as HTMLElement).querySelector('dl') as HTMLElement
  const etiqueta = within(dl).getByText('Ubicación')
  return etiqueta.parentElement as HTMLElement
}

describe('HU-51 esc. 1: ubicación del DS18B20 visible en la ficha y persistente', () => {
  let backend: ReturnType<typeof backendEnMemoria> | undefined
  afterEach(() => backend?.adaptador.restaurar())

  it('la ficha muestra la ubicación registrada para ese device_id', async () => {
    backend = backendEnMemoria(ficha({ ubicacion: 'Sala 1 — estante 2, sonda en la bandeja central' }))
    abrirFicha()
    expect(await ubicacionEnLaFicha()).toHaveTextContent('Sala 1 — estante 2, sonda en la bandeja central')
  })

  it('al guardar una ubicación nueva, el PATCH va al device_id, la ficha la muestra y sigue ahí al reabrirla', async () => {
    backend = backendEnMemoria(ficha())
    const vista = abrirFicha()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Editar ubicación de FARM-01-CDL' }))
    const campo = screen.getByRole('textbox', { name: 'Ubicación' })
    await user.clear(campo)
    await user.type(campo, 'Almacén QA — puerta, sonda DS18B20 a media altura')
    await user.click(screen.getByRole('button', { name: 'Guardar' }))

    const patch = backend.adaptador.peticiones.find((p) => p.method === 'patch')
    expect(patch?.url).toBe('/api/dispositivos/FARM-01-CDL/instalacion')
    expect(JSON.parse(patch?.data as string)).toMatchObject({ ubicacion: 'Almacén QA — puerta, sonda DS18B20 a media altura' })
    expect(await screen.findByText('Instalación actualizada correctamente.')).toBeInTheDocument()

    // Tras guardar, la tarjeta vuelve a modo lectura con el valor que devolvió el backend.
    await waitFor(async () => expect(await ubicacionEnLaFicha()).toHaveTextContent('Almacén QA — puerta, sonda DS18B20 a media altura'), { timeout: 2000 })
    expect(backend.guardado().ubicacion).toBe('Almacén QA — puerta, sonda DS18B20 a media altura')

    // «Recargar»: desmontar y volver a abrir la ficha pide de nuevo /api/dispositivos.
    vista.unmount()
    const getsAntes = backend.adaptador.peticiones.filter((p) => p.method === 'get' && p.url === '/api/dispositivos').length
    abrirFicha()
    expect(await ubicacionEnLaFicha()).toHaveTextContent('Almacén QA — puerta, sonda DS18B20 a media altura')
    const getsDespues = backend.adaptador.peticiones.filter((p) => p.method === 'get' && p.url === '/api/dispositivos').length
    expect(getsDespues).toBeGreaterThan(getsAntes)
  })
})

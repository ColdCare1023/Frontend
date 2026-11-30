/**
 * HU-44 esc. 2 con el broker administrado por API: la rotación queda
 * «esperando_relevo» y se confirma con el token ya cargado en el nodo.
 * Con el broker manual (EMQX Serverless) no se pide token.
 */
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import type { Dispositivo } from '@/domain/entities/Dispositivo'

const flota = vi.hoisted(() => ({ confirmarBroker: vi.fn(async () => 'ok' as const) }))
vi.mock('@/presentation/pages/dispositivos/contextoFlota', () => ({ useFlota: () => flota }))

import { TabSeguridad } from '@/presentation/pages/dispositivos/detalle/TabSeguridad'

function dispositivo(over: Partial<Dispositivo> = {}): Dispositivo {
  return {
    id: 'FARM-01-CDL',
    nombre: 'Refrigerador principal',
    ubicacion: 'Estante 2',
    estado_conectividad: 'online',
    activo: true,
    firmware_version: '1.0.0',
    motivo_baja: null,
    descripcion_baja: null,
    dado_de_baja_en: null,
    reemplaza_a_device_id: null,
    fecha_ultima_calibracion: null,
    numero_certificado_calibracion: null,
    fecha_proxima_calibracion: null,
    observaciones_calibracion: null,
    fecha_instalacion: null,
    instalado_por: null,
    observaciones_instalacion: null,
    responsable_nombre: null,
    responsable_email: null,
    responsable_telefono: null,
    broker_pendiente: 'aprovisionar',
    broker_pendiente_motivo: 'esperando_relevo',
    ...over,
  }
}

const TOKEN = 'tokenDelRelevo-0123456789abcdef'

describe('ConsolaBroker — HU-44 esc. 2', () => {
  it('con el relevo pendiente pide el token y lo envía al confirmar', async () => {
    const usuario = userEvent.setup()
    render(<MemoryRouter><TabSeguridad dispositivo={dispositivo()} /></MemoryRouter>)

    await usuario.type(screen.getByLabelText('Token cargado en el nodo como relevo'), TOKEN)
    await usuario.click(screen.getByRole('button', { name: /confirmar en la consola/i }))

    expect(flota.confirmarBroker).toHaveBeenCalledWith('FARM-01-CDL', '', TOKEN)
  })

  it('con el broker manual no pide token', () => {
    render(<MemoryRouter><TabSeguridad dispositivo={dispositivo({ broker_pendiente_motivo: 'modo_manual' })} /></MemoryRouter>)

    expect(screen.queryByLabelText('Token cargado en el nodo como relevo')).not.toBeInTheDocument()
  })
})

describe('ConsolaBroker — HU-44 esc. 3: expulsión de sesión pendiente', () => {
  it('rotula «expulsar_sesion» con texto, no con la clave de traducción', () => {
    render(
      <MemoryRouter>
        <TabSeguridad dispositivo={dispositivo({ broker_pendiente: 'expulsar_sesion', broker_pendiente_motivo: 'api_broker_error' })} />
      </MemoryRouter>,
    )

    expect(screen.queryByText(/dispositivos\.(brokerPendiente|confirmarBrokerDescripcion)\./)).not.toBeInTheDocument()
    expect(screen.getByText(/expulsar la sesión abierta del nodo/i)).toBeInTheDocument()
    expect(screen.getByText(/reintentar la expulsión de la sesión de FARM-01-CDL/i)).toBeInTheDocument()
  })
})

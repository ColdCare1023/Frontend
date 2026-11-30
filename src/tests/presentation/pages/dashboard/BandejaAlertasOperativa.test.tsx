import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useAlertasPendientes } from '@/application/hooks/useAlertasPendientes'
import { useAuthStore } from '@/application/stores/authStore'
import type { AlertaTermica } from '@/domain/entities/AlertaTermica'
import type { Rol } from '@/domain/value-objects/Rol'
import { BandejaAlertasOperativa } from '@/presentation/pages/dashboard/BandejaAlertasOperativa'
import type { EventoAlertaActualizada, OyentesTiempoReal } from '@/infrastructure/sse/sseClient'
import { instalarAdaptadorFalso } from '@/tests/ayudas'

// Captura los oyentes SSE para simular `alerta_actualizada` de otra sesión (D6).
const oyentesSse = vi.hoisted(() => new Set<OyentesTiempoReal>())
vi.mock('@/infrastructure/sse/sseClient', () => ({
  suscribirseTiempoReal: (o: OyentesTiempoReal) => {
    oyentesSse.add(o)
    return () => oyentesSse.delete(o)
  },
}))
const atendidaEnSse = (id: string): EventoAlertaActualizada => ({
  tipo: 'alerta_actualizada', id, device_id: id, estado: 'atendida', cambio: 'atencion',
  actor_id: 'u-otra', timestamp: '2026-11-01T12:10:00Z',
})
const emitirSse = (evento: EventoAlertaActualizada) => oyentesSse.forEach((o) => o.onAlerta?.(evento))

function alerta(id: string): AlertaTermica {
  return {
    id, reading_id: 'l-1', device_id: id, nivel_riesgo: 'excursion_critica', mensaje: 'Temperatura fuera de rango.',
    estado: 'pendiente', created_at: '2026-11-01T12:00:00Z', temperatura_pico: 9.7,
    revisada: false, revisada_por: null, reconocida_en: null, atendida_en: null,
  }
}

const nombres = new Map([['EQ-1', 'Nevera principal']])
function Vista() {
  return <BandejaAlertasOperativa bandeja={useAlertasPendientes()} nombres={nombres} />
}

describe('Atención de alertas en la pantalla de monitoreo', () => {
  let filas: AlertaTermica[]
  let fallaListado: boolean
  let estadoAlGuardar: number
  let estadoAlReconocer: number
  let adaptador: ReturnType<typeof instalarAdaptadorFalso>

  function montar(rol: Rol = 'farmaceutico') {
    useAuthStore.setState({ usuario: { id: 'qa', email: 'qa@example.test', rol, expiraEn: Date.now() + 60_000 }, autenticado: true })
    render(<MemoryRouter><Vista /></MemoryRouter>)
    return userEvent.setup()
  }

  beforeEach(() => {
    oyentesSse.clear()
    filas = [alerta('EQ-1')]
    fallaListado = false
    estadoAlGuardar = 201
    estadoAlReconocer = 200
    adaptador = instalarAdaptadorFalso((req) => {
      if (req.method === 'get' && req.url === '/api/alertas') {
        return fallaListado ? { status: 503 } : { data: filas.filter((a) => a.estado === req.params.estado) }
      }
      if (req.method === 'patch' && req.url === '/api/alertas/EQ-1/revisar') {
        if (estadoAlReconocer === 200) filas[0] = { ...filas[0], estado: 'reconocida', revisada: true }
        return { status: estadoAlReconocer }
      }
      if (req.method === 'post' && req.url === '/api/alertas/EQ-1/acciones-correctivas') {
        if (estadoAlGuardar === 201) {
          filas[0] = { ...filas[0], estado: 'atendida' }
          // Como el backend real: publica tras el COMMIT y antes de responder;
          // el evento de la propia sesión puede llegar antes que la respuesta.
          emitirSse(atendidaEnSse('EQ-1'))
        }
        return { status: estadoAlGuardar }
      }
      return { data: [] }
    })
  })
  afterEach(() => adaptador.restaurar())

  // HU-21 esc. 3: la alerta sin atención más allá del tiempo operativo se
  // marca «Vencida» y sigue en la bandeja, pendiente de acción.
  it('marca como vencida la alerta sin atención más allá del plazo y la mantiene pendiente', async () => {
    filas = [{ ...alerta('EQ-1'), atencion_vencida: true, sin_atencion_minutos: 30, atencion_vence_en: '2026-11-01T12:30:00Z' }]
    montar()
    expect(await screen.findByText(/Vencida: sin atención por más de 30 min/)).toBeVisible()
    expect(screen.getByRole('button', { name: /Atender.*Nevera principal/ })).toBeVisible()
  })

  it('sin el campo (backend anterior) no marca nada ni falla', async () => {
    montar()
    expect(await screen.findByRole('button', { name: /Atender.*Nevera principal/ })).toBeVisible()
    expect(screen.queryByText(/Vencida/)).not.toBeInTheDocument()
  })

  it('una alerta reciente con plazo futuro no se marca', async () => {
    filas = [{ ...alerta('EQ-1'), atencion_vencida: false, sin_atencion_minutos: 30, atencion_vence_en: '2999-01-01T00:00:00Z' }]
    montar()
    expect(await screen.findByRole('button', { name: /Atender.*Nevera principal/ })).toBeVisible()
    expect(screen.queryByText(/Vencida/)).not.toBeInTheDocument()
  })

  // Revisión R5: sin SSE nuevo ni relectura, la marca debe aparecer en cuanto
  // vence el plazo (temporizador), no en el próximo repintado casual.
  it('marca la alerta como vencida en cuanto pasa el plazo, sin releer el listado', async () => {
    const vence = new Date(Date.now() + 400).toISOString()
    filas = [{ ...alerta('EQ-1'), atencion_vencida: false, sin_atencion_minutos: 30, atencion_vence_en: vence }]
    montar()
    expect(await screen.findByRole('button', { name: /Atender.*Nevera principal/ })).toBeVisible()
    expect(screen.queryByText(/Vencida/)).not.toBeInTheDocument()
    const lecturas = adaptador.peticiones.filter((r) => r.url === '/api/alertas').length
    expect(await screen.findByText(/Vencida: sin atención por más de 30 min/, {}, { timeout: 2000 })).toBeVisible()
    expect(adaptador.peticiones.filter((r) => r.url === '/api/alertas').length).toBe(lecturas)
  })

  it('abre una sola alerta, recuerda el borrador al cerrar y devuelve el foco al botón', async () => {
    const user = montar()
    const abrir = await screen.findByRole('button', { name: /Atender.*Nevera principal/ })
    await user.click(abrir)
    const dialogo = await screen.findByRole('dialog')
    const decision = within(dialogo).getByRole('textbox', { name: /decisión adoptada/i })
    await user.type(decision, 'Trasladar')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(abrir).toHaveFocus())
    await user.click(abrir)
    expect(within(await screen.findByRole('dialog')).getByRole('textbox', { name: /decisión adoptada/i })).toHaveValue('Trasladar')
  })

  it('reconoce, conserva la alerta abierta en la bandeja y registra su acción sin cambiar de ruta', async () => {
    const user = montar()
    await user.click(await screen.findByRole('button', { name: /Atender.*Nevera principal/ }))
    const dialogo = within(await screen.findByRole('dialog'))
    await user.click(dialogo.getByRole('button', { name: 'Reconocer' }))
    expect(await dialogo.findByText('Reconocida')).toBeVisible()
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement)
    await user.type(dialogo.getByRole('textbox', { name: /decisión/i }), 'Trasladar')
    await user.type(dialogo.getByRole('textbox', { name: /acción realizada/i }), 'Traslado al equipo de reserva')
    await user.type(dialogo.getByRole('textbox', { name: /justificación/i }), 'Temperatura fuera de rango')
    await user.click(dialogo.getByRole('button', { name: 'Guardar acción' }))
    expect(await dialogo.findByText(/acción correctiva registrada/i)).toBeVisible()
    expect(dialogo.queryByRole('link')).not.toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Alertas pendientes' })).toHaveFocus())
    expect(screen.getByText('No hay alertas sin atender.')).toBeVisible()
  })

  // Revisión D6 (HU-23 esc. 3): otra sesión atiende la alerta que este
  // usuario tiene abierta. El panel debe dejar de ofrecer «Registrar acción»
  // y decirlo, no esperar al 409 al guardar.
  it('si otra sesión atiende la alerta abierta, retira el formulario y lo avisa', async () => {
    const user = montar()
    await user.click(await screen.findByRole('button', { name: /Atender.*Nevera principal/ }))
    const dialogo = within(await screen.findByRole('dialog'))
    await user.type(dialogo.getByRole('textbox', { name: /decisión/i }), 'Trasladar')

    filas[0] = { ...filas[0], estado: 'atendida', revisada: true }
    act(() => emitirSse(atendidaEnSse('EQ-1')))

    expect(await dialogo.findByText(/ya la atendió otra persona/i)).toBeVisible()
    expect(dialogo.queryByRole('textbox', { name: /decisión/i })).not.toBeInTheDocument()
    expect(dialogo.queryByRole('button', { name: /guardar acción|reconocer/i })).not.toBeInTheDocument()
    expect(dialogo.getByText('Atendida')).toBeVisible()
    expect(await dialogo.findByText('Cronología de atención')).toBeVisible()
    // La bandeja ya no la cuenta como pendiente.
    await waitFor(() => expect(screen.queryByRole('button', { name: /Atender.*Nevera principal/ })).not.toBeInTheDocument())
  })

  it('el evento de la propia atención no se confunde con otra sesión', async () => {
    const user = montar()
    await user.click(await screen.findByRole('button', { name: /Atender.*Nevera principal/ }))
    const dialogo = within(await screen.findByRole('dialog'))
    await user.type(dialogo.getByRole('textbox', { name: /decisión/i }), 'Trasladar')
    await user.type(dialogo.getByRole('textbox', { name: /acción realizada/i }), 'Traslado al equipo de reserva')
    await user.type(dialogo.getByRole('textbox', { name: /justificación/i }), 'Temperatura fuera de rango')
    await user.click(dialogo.getByRole('button', { name: 'Guardar acción' }))

    expect(await dialogo.findByText(/acción correctiva registrada/i)).toBeVisible()
    expect(dialogo.queryByText(/ya la atendió otra persona/i)).not.toBeInTheDocument()
  })

  it.each(['tecnico', 'auditor'] as const)('el rol %s consulta la cronología sin acciones de escritura ni salida del tablero', async (rol) => {
    const user = montar(rol)
    await user.click(await screen.findByRole('button', { name: /Ver detalle.*Nevera principal/ }))
    const dialogo = within(await screen.findByRole('dialog'))
    expect(await dialogo.findByText('Cronología de atención')).toBeVisible()
    expect(dialogo.queryByRole('button', { name: /reconocer|guardar acción/i })).not.toBeInTheDocument()
    expect(dialogo.queryByRole('link')).not.toBeInTheDocument()
  })

  it('permite reintentar la carga y conserva los campos si el permiso cambia o falla el servidor', async () => {
    fallaListado = true
    const user = montar('administrador')
    expect(await screen.findByRole('alert')).toHaveTextContent(/alertas/i)
    fallaListado = false
    await user.click(screen.getByRole('button', { name: 'Volver a intentar' }))
    await user.click(await screen.findByRole('button', { name: /Atender.*Nevera principal/ }))
    const dialogo = within(await screen.findByRole('dialog'))
    estadoAlReconocer = 403
    await user.click(dialogo.getByRole('button', { name: 'Reconocer' }))
    expect(await dialogo.findByRole('alert')).toHaveTextContent(/farmacéutico/i)
    estadoAlGuardar = 503
    await user.type(dialogo.getByRole('textbox', { name: /decisión/i }), 'Traslado')
    await user.type(dialogo.getByRole('textbox', { name: /acción realizada/i }), 'A reserva')
    await user.type(dialogo.getByRole('textbox', { name: /justificación/i }), 'Excursión')
    await user.click(dialogo.getByRole('button', { name: 'Guardar acción' }))
    expect(await dialogo.findByText(/tu texto se conserva/i)).toBeVisible()
    expect(dialogo.getByRole('textbox', { name: /decisión/i })).toHaveValue('Traslado')
  })

  it('presenta dos alertas y revela las restantes en la misma pantalla', async () => {
    filas = [1, 2, 3, 4].map((n) => alerta(`EQ-${n}`))
    const user = montar()
    const mas = await screen.findByText('Otras alertas (2)')
    expect(screen.queryByRole('button', { name: /Atender.*EQ-3/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Atender.*EQ-4/ })).not.toBeInTheDocument()
    await user.click(mas)
    expect(screen.getByRole('button', { name: /Atender.*EQ-4/ })).toBeVisible()
  })
})

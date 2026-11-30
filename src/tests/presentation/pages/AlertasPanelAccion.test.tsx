import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useAuthStore } from '@/application/stores/authStore'
import type { AccionCorrectiva, AlertaTermica } from '@/domain/entities/AlertaTermica'
import type { Rol } from '@/domain/value-objects/Rol'
import { fechaHora } from '@/lib/formato'

const useAlertas = vi.hoisted(() => vi.fn())
const useIncidentesOperativos = vi.hoisted(() => vi.fn())
const useAtendidasRecientes = vi.hoisted(() => vi.fn())
vi.mock('@/application/hooks/useAlertas', () => ({ useAlertas }))
vi.mock('@/application/hooks/useIncidentesOperativos', () => ({ useIncidentesOperativos }))
vi.mock('@/application/hooks/useAtendidasRecientes', () => ({ useAtendidasRecientes }))

import { AlertasPage } from '@/presentation/pages/AlertasPage'

const alerta = (over: Partial<AlertaTermica> = {}): AlertaTermica => ({
  id: 'al-1',
  reading_id: 'l-1',
  device_id: 'FARM-01-CDL',
  nivel_riesgo: 'excursion_critica',
  mensaje: 'Temperatura fuera del rango 2-8 °C',
  revisada: false,
  revisada_por: null,
  created_at: '2026-07-25T12:00:00Z',
  estado: 'pendiente',
  reconocida_en: null,
  atendida_en: null,
  ...over,
})

function sesionCon(rol: Rol) {
  useAuthStore.setState({
    usuario: { id: 'u-1', email: `${rol}@upc.pe`, rol, expiraEn: Date.now() + 3600_000 },
    autenticado: true,
  })
}

function montar(alertas: AlertaTermica[], over: Record<string, unknown> = {}) {
  const valor = {
    alertas,
    cargando: false,
    errorCarga: false,
    filtro: 'pendiente',
    setFiltro: vi.fn(),
    reintentar: vi.fn(),
    reconocerAlerta: vi.fn().mockResolvedValue('ok'),
    registrarAccionCorrectiva: vi.fn().mockResolvedValue('ok'),
    obtenerCicloAtencion: vi.fn().mockResolvedValue([]),
    rectificarAccion: vi.fn().mockResolvedValue('ok'),
    ...over,
  }
  useAlertas.mockReturnValue(valor)
  const vista = render(
    <MemoryRouter>
      <AlertasPage />
    </MemoryRouter>,
  )
  /** La lista se releyó (p. ej. por SSE) y trae estas alertas. */
  const releer = (siguientes: AlertaTermica[]) => {
    useAlertas.mockReturnValue({ ...valor, alertas: siguientes })
    vista.rerender(
      <MemoryRouter>
        <AlertasPage />
      </MemoryRouter>,
    )
  }
  return { ...valor, releer }
}

async function abrirAccion(usuario = userEvent.setup(), equipo = 'FARM-01-CDL') {
  await usuario.click(screen.getByRole('button', { name: new RegExp(`registrar acción correctiva para la alerta de ${equipo}`, 'i') }))
  return { usuario, dialogo: await screen.findByRole('dialog') }
}

async function completar(usuario: ReturnType<typeof userEvent.setup>, dialogo: HTMLElement) {
  await usuario.type(within(dialogo).getByLabelText('Decisión adoptada'), '  Inmovilizar  ')
  await usuario.type(within(dialogo).getByLabelText('Acción realizada'), 'Se reubicaron los viales ')
  await usuario.type(within(dialogo).getByLabelText('Justificación'), ' Superó 8 °C')
}

describe('Panel de acción correctiva (HU-27)', () => {
  beforeEach(() => {
    useAlertas.mockReset()
    useIncidentesOperativos.mockReturnValue({ incidentes: [], cargando: false, errorCarga: false, consultar: vi.fn() })
    useAtendidasRecientes.mockReturnValue({ alertas: [], estado: 'listo', limite: 50, recargar: vi.fn() })
    sesionCon('farmaceutico')
  })

  it('abre el panel en la pestaña Acción con las tres casillas de HU-27 en orden', async () => {
    montar([alerta()])
    const { dialogo } = await abrirAccion()

    expect(within(dialogo).getByRole('tab', { name: 'Acción correctiva' })).toHaveAttribute('aria-selected', 'true')
    const campos = within(dialogo).getAllByRole('textbox').map((c) => c.id)
    expect(campos).toEqual(['accion-decision', 'accion-descripcion', 'accion-justificacion'])
    expect(document.activeElement).toBe(within(dialogo).getByLabelText('Decisión adoptada'))
  })

  it('Guardar queda aria-disabled y explica qué falta hasta completar los tres campos', async () => {
    const { registrarAccionCorrectiva } = montar([alerta()])
    const { usuario, dialogo } = await abrirAccion()

    const guardar = within(dialogo).getByRole('button', { name: /guardar acción/i })
    expect(guardar).toHaveAttribute('aria-disabled', 'true')
    expect(guardar).toHaveAccessibleDescription(/falta completar: decisión adoptada/i)
    await usuario.click(guardar)
    expect(registrarAccionCorrectiva).not.toHaveBeenCalled()
  })

  it('envía decisión, descripción y justificación recortadas', async () => {
    const { registrarAccionCorrectiva } = montar([alerta()])
    const { usuario, dialogo } = await abrirAccion()
    await completar(usuario, dialogo)
    await usuario.click(within(dialogo).getByRole('button', { name: /guardar acción/i }))

    expect(registrarAccionCorrectiva).toHaveBeenCalledWith('al-1', {
      decision: 'Inmovilizar',
      descripcion: 'Se reubicaron los viales',
      justificacion: 'Superó 8 °C',
    })
  })

  it('tras guardar anuncia, pasa a Cronología y no se cierra', async () => {
    montar([alerta()])
    const { usuario, dialogo } = await abrirAccion()
    await completar(usuario, dialogo)
    await usuario.click(within(dialogo).getByRole('button', { name: /guardar acción/i }))

    expect(await within(dialogo).findByText('Acción correctiva registrada.')).toBeInTheDocument()
    await waitFor(() => expect(within(dialogo).getByRole('heading', { name: 'Cronología de atención' })).toBeInTheDocument())
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('conflicto 409 conserva el borrador y ofrece ver la cronología', async () => {
    montar([alerta()], { registrarAccionCorrectiva: vi.fn().mockResolvedValue('conflicto') })
    const { usuario, dialogo } = await abrirAccion()
    await completar(usuario, dialogo)
    await usuario.click(within(dialogo).getByRole('button', { name: /guardar acción/i }))

    expect(await within(dialogo).findByRole('alert')).toHaveTextContent(/actualizada por otra persona/i)
    expect(within(dialogo).getByLabelText('Decisión adoptada')).toHaveValue('  Inmovilizar  ')
    expect(within(dialogo).getByRole('button', { name: 'Ver cronología' })).toBeInTheDocument()
  })

  it('error de red conserva el borrador y muestra el error', async () => {
    montar([alerta()], { registrarAccionCorrectiva: vi.fn().mockResolvedValue('error') })
    const { usuario, dialogo } = await abrirAccion()
    await completar(usuario, dialogo)
    await usuario.click(within(dialogo).getByRole('button', { name: /guardar acción/i }))

    expect(await within(dialogo).findByRole('alert')).toHaveTextContent(/no se pudo guardar la acción/i)
    expect(within(dialogo).getByLabelText('Justificación')).toHaveValue(' Superó 8 °C')
  })

  it('el borrador de una alerta no aparece en otra', async () => {
    montar([alerta(), alerta({ id: 'al-2', device_id: 'FARM-02-CDL', created_at: '2026-07-25T13:00:00Z' })])
    const usuario = userEvent.setup()
    const { dialogo } = await abrirAccion(usuario)
    await usuario.type(within(dialogo).getByLabelText('Decisión adoptada'), 'Inmovilizar')
    await usuario.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    const otra = await abrirAccion(usuario, 'FARM-02-CDL')
    expect(within(otra.dialogo).getByLabelText('Decisión adoptada')).toHaveValue('')
    await usuario.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    // Esc conserva el borrador de la primera.
    const primera = await abrirAccion(usuario)
    expect(within(primera.dialogo).getByLabelText('Decisión adoptada')).toHaveValue('Inmovilizar')
  })

  it('Ctrl+Enter guarda cuando el formulario es válido', async () => {
    const { registrarAccionCorrectiva } = montar([alerta()])
    const { usuario, dialogo } = await abrirAccion()
    await completar(usuario, dialogo)
    await usuario.keyboard('{Control>}{Enter}{/Control}')

    expect(registrarAccionCorrectiva).toHaveBeenCalledTimes(1)
  })

  it('al cerrar devuelve el foco al botón que lo abrió', async () => {
    montar([alerta()])
    const usuario = userEvent.setup()
    const boton = screen.getByRole('button', { name: /registrar acción correctiva/i })
    await usuario.click(boton)
    await screen.findByRole('dialog')
    await usuario.keyboard('{Escape}')

    await waitFor(() => expect(document.activeElement).toBe(boton))
  })

  // Revisión D6 (HU-23 esc. 3): otra sesión la atendió con el panel abierto;
  // la relectura de la lista trae el estado nuevo y el panel lo respeta.
  it('si la lista releída la trae atendida por otra sesión, retira el formulario y lo avisa', async () => {
    const { releer } = montar([alerta()], { filtro: 'todas' })
    const { dialogo } = await abrirAccion()
    releer([alerta({ estado: 'atendida', revisada: true, reconocida_en: '2026-07-25T12:10:00Z', atendida_en: '2026-07-25T12:10:00Z' })])

    expect(await within(dialogo).findByText(/ya la atendió otra persona/i)).toBeVisible()
    expect(within(dialogo).queryByLabelText('Decisión adoptada')).not.toBeInTheDocument()
    expect(within(dialogo).queryByRole('tab', { name: 'Acción correctiva' })).not.toBeInTheDocument()
    expect(within(dialogo).getByRole('heading', { name: 'Cronología de atención' })).toHaveFocus()
  })

  it('auditor y alertas atendidas no tienen pestaña Acción', async () => {
    montar([alerta({ estado: 'atendida' })], { filtro: 'atendida' })
    const usuario = userEvent.setup()
    await usuario.click(screen.getByRole('button', { name: /cronología de atención/i }))
    const dialogo = await screen.findByRole('dialog')

    expect(within(dialogo).queryByRole('tablist')).not.toBeInTheDocument()
    expect(within(dialogo).queryByLabelText('Decisión adoptada')).not.toBeInTheDocument()
  })
})

describe('HU-23: acción sobre una PENDIENTE (reconocimiento implícito) y RBAC', () => {
  beforeEach(() => {
    useAlertas.mockReset()
    useIncidentesOperativos.mockReturnValue({ incidentes: [], cargando: false, errorCarga: false, consultar: vi.fn() })
    useAtendidasRecientes.mockReturnValue({ alertas: [], estado: 'listo', limite: 50, recargar: vi.fn() })
    sesionCon('farmaceutico')
  })

  const accionDe = (over: Partial<AccionCorrectiva> = {}): AccionCorrectiva => ({
    id: 'ac-1',
    alert_id: 'al-1',
    usuario_id: 'u-7',
    usuario_nombre: 'Farmacéutica Siete',
    decision: 'Inmovilizar el lote',
    descripcion: 'Se trasladaron los viales',
    justificacion: 'Superó 8 °C',
    created_at: '2026-07-25T12:30:00.200Z',
    corrige_accion_id: null,
    ...over,
  })

  it('la cronología muestra REVISAR_ALERTA y luego la acción, en orden y con quien la reconoció', async () => {
    // Lo que devuelve el backend tras la acción sobre una pendiente: reconocida
    // y atendida en el mismo instante y por la misma persona.
    const atendida = alerta({
      estado: 'atendida',
      revisada: true,
      revisada_por: 'u-7',
      reconocida_en: '2026-07-25T12:30:00Z',
      atendida_en: '2026-07-25T12:30:00Z',
    })
    montar([atendida], { filtro: 'atendida', obtenerCicloAtencion: vi.fn().mockResolvedValue([accionDe()]) })

    await userEvent.setup().click(screen.getByRole('button', { name: /cronología de atención/i }))
    const dialogo = await screen.findByRole('dialog')
    const lista = within(dialogo).getByRole('list', { name: 'Cronología de atención' })
    await within(lista).findByText('Acción correctiva registrada')

    const titulos = within(lista)
      .getAllByRole('listitem')
      .map((item) => item.querySelector('p')?.textContent)
    expect(titulos).toEqual(['Alerta generada', 'Alerta reconocida', 'Acción correctiva registrada'])
    const reconocida = within(lista).getAllByRole('listitem')[1]
    expect(reconocida).toHaveTextContent('Responsable: Farmacéutica Siete')
    expect(reconocida).toHaveTextContent('Reconocida al registrar la acción correctiva')
  })

  it('un reconocimiento previo (PATCH /revisar) no se rotula como implícito', async () => {
    const atendida = alerta({
      estado: 'atendida',
      revisada: true,
      revisada_por: 'u-7',
      revisada_por_nombre: 'Farmacéutica Siete',
      reconocida_en: '2026-07-25T12:05:00Z',
      atendida_en: '2026-07-25T12:30:00Z',
    })
    montar([atendida], { filtro: 'atendida', obtenerCicloAtencion: vi.fn().mockResolvedValue([accionDe()]) })

    await userEvent.setup().click(screen.getByRole('button', { name: /cronología de atención/i }))
    const dialogo = await screen.findByRole('dialog')
    await within(dialogo).findByText('Acción correctiva registrada')
    expect(within(dialogo).getByText('Alerta reconocida')).toBeInTheDocument()
    expect(within(dialogo).queryByText('Reconocida al registrar la acción correctiva')).not.toBeInTheDocument()
  })

  it('«Registrar acción» se ofrece en una PENDIENTE (el backend la reconoce al registrar)', () => {
    montar([alerta()])
    expect(screen.getByRole('button', { name: /registrar acción correctiva/i })).toBeInTheDocument()
  })

  it('un 403 del backend se explica y conserva el borrador', async () => {
    montar([alerta()], { registrarAccionCorrectiva: vi.fn().mockResolvedValue('prohibido') })
    const { usuario, dialogo } = await abrirAccion()
    await completar(usuario, dialogo)
    await usuario.click(within(dialogo).getByRole('button', { name: /guardar acción/i }))

    expect(await within(dialogo).findByRole('alert')).toHaveTextContent(/tu rol no puede registrar acciones correctivas/i)
    expect(within(dialogo).getByLabelText('Decisión adoptada')).toHaveValue('  Inmovilizar  ')
  })

  it.each<Rol>(['tecnico', 'auditor'])('%s no ve «Registrar acción» ni la pestaña Acción', async (rol) => {
    sesionCon(rol)
    montar([alerta()])

    expect(screen.queryByRole('button', { name: /registrar acción/i })).not.toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: /cronología de atención/i }))
    const dialogo = await screen.findByRole('dialog')
    expect(within(dialogo).queryByRole('tab', { name: 'Acción correctiva' })).not.toBeInTheDocument()
  })
})

/**
 * HU-23 esc. 4: el detalle muestra cronológicamente los eventos de atención
 * (reconocimiento, decisión, acción, justificación, responsable y timestamp)
 * sin permitir su modificación silenciosa. Se afirma cada campo dentro de su
 * entrada y la hora como `<time dateTime>` con el texto que ve el usuario.
 */
describe('HU-23 esc. 4: cronología del detalle con decisión, justificación y hora', () => {
  beforeEach(() => {
    useAlertas.mockReset()
    useIncidentesOperativos.mockReturnValue({ incidentes: [], cargando: false, errorCarga: false, consultar: vi.fn() })
    useAtendidasRecientes.mockReturnValue({ alertas: [], estado: 'listo', limite: 50, recargar: vi.fn() })
    sesionCon('auditor')
  })

  const atendida = alerta({
    estado: 'atendida',
    revisada: true,
    revisada_por: 'u-3',
    revisada_por_nombre: 'QF Rosa Díaz',
    created_at: '2026-07-25T12:00:00Z',
    reconocida_en: '2026-07-25T12:05:00Z',
    atendida_en: '2026-07-25T12:20:00Z',
  })
  const original: AccionCorrectiva = {
    id: 'ac-1',
    alert_id: 'al-1',
    usuario_id: 'u-3',
    usuario_nombre: 'QF Rosa Díaz',
    decision: 'Inmovilizar el lote',
    descripcion: 'Se trasladaron los viales al refrigerador de respaldo',
    justificacion: 'La sonda marcó 9,1 °C durante 12 min',
    created_at: '2026-07-25T12:20:00Z',
    corrige_accion_id: null,
    vigente: false,
  }
  const rectificacion: AccionCorrectiva = {
    id: 'ac-2',
    alert_id: 'al-1',
    usuario_id: 'u-3',
    usuario_nombre: 'QF Rosa Díaz',
    decision: 'Inmovilizar el lote',
    descripcion: 'Se trasladaron los viales al refrigerador de respaldo',
    justificacion: 'La sonda marcó 9,1 °C durante 14 min (registro corregido)',
    motivo_rectificacion: 'Duración mal transcrita',
    created_at: '2026-07-25T12:45:00Z',
    corrige_accion_id: 'ac-1',
    vigente: true,
  }

  async function abrirCronologia(ciclo: AccionCorrectiva[]) {
    montar([atendida], { filtro: 'atendida', obtenerCicloAtencion: vi.fn().mockResolvedValue(ciclo) })
    await userEvent.setup().click(screen.getByRole('button', { name: /cronología de atención/i }))
    const dialogo = await screen.findByRole('dialog')
    const lista = within(dialogo).getByRole('list', { name: 'Cronología de atención' })
    await within(lista).findByText('Acción correctiva registrada')
    return { dialogo, lista, entradas: within(lista).getAllByRole('listitem') }
  }

  const horaDe = (entrada: HTMLElement) => entrada.querySelector('time')

  it('la entrada de la acción muestra decisión, acción, justificación, responsable y hora', async () => {
    const { entradas } = await abrirCronologia([{ ...original, vigente: true }])
    const accion = entradas.at(-1) as HTMLElement

    expect(accion).toHaveTextContent('Decisión adoptada: Inmovilizar el lote')
    expect(accion).toHaveTextContent('Se trasladaron los viales al refrigerador de respaldo')
    expect(accion).toHaveTextContent('Justificación: La sonda marcó 9,1 °C durante 12 min')
    expect(accion).toHaveTextContent('Responsable: QF Rosa Díaz')
    const hora = horaDe(accion)
    expect(hora).toHaveAttribute('dateTime', '2026-07-25T12:20:00Z')
    expect(hora?.textContent).toBe(fechaHora('2026-07-25T12:20:00Z'))
  })

  it('los eventos van en orden cronológico, cada uno con su hora (alerta, reconocimiento, acción, rectificación)', async () => {
    const { entradas } = await abrirCronologia([original, rectificacion])

    const titulos = entradas.map((e) => e.querySelector('p')?.textContent?.replace('Rectificada', '').trim())
    expect(titulos).toEqual(['Alerta generada', 'Alerta reconocida', 'Acción correctiva registrada', 'Justificación rectificada'])
    const horas = entradas.map((e) => horaDe(e)?.getAttribute('dateTime'))
    expect(horas).toEqual(['2026-07-25T12:00:00Z', '2026-07-25T12:05:00Z', '2026-07-25T12:20:00Z', '2026-07-25T12:45:00Z'])
    expect(entradas[1]).toHaveTextContent('Responsable: QF Rosa Díaz')
  })

  it('sin modificación silenciosa: la rectificación es un evento nuevo y la acción original sigue visible, marcada', async () => {
    const { dialogo, entradas } = await abrirCronologia([original, rectificacion])

    const [, , anterior, nueva] = entradas
    expect(anterior).toHaveTextContent('Justificación: La sonda marcó 9,1 °C durante 12 min')
    expect(within(anterior).getByText('Rectificada')).toBeInTheDocument()
    expect(nueva).toHaveTextContent('Justificación: La sonda marcó 9,1 °C durante 14 min (registro corregido)')
    expect(nueva).toHaveTextContent('Motivo: Duración mal transcrita')
    // El detalle es de solo lectura: ningún campo editable sobre los eventos.
    expect(within(dialogo).queryAllByRole('textbox')).toHaveLength(0)
  })

  /**
   * Revisión adversarial: con el auditor la aserción anterior es trivial (nunca
   * tiene controles de escritura). Con un farmacéutico, que SÍ puede rectificar,
   * los eventos registrados siguen sin campos editables ni botones de editar o
   * borrar; solo la versión vigente ofrece «Rectificar», y rectificar abre un
   * formulario para un evento NUEVO (el original queda intacto y marcado).
   */
  it('sin modificación silenciosa con un rol que puede rectificar (farmacéutico)', async () => {
    sesionCon('farmaceutico')
    const { dialogo, lista, entradas } = await abrirCronologia([original, rectificacion])
    const [generada, reconocida, anterior, nueva] = entradas

    expect(within(lista).queryAllByRole('textbox')).toHaveLength(0)
    expect(within(dialogo).queryByRole('button', { name: /editar|eliminar|borrar/i })).not.toBeInTheDocument()
    for (const entrada of [generada, reconocida, anterior]) {
      expect(within(entrada).queryByRole('button', { name: /^rectificar$/i })).not.toBeInTheDocument()
    }
    // La única vía de cambio está en la versión vigente.
    await userEvent.setup().click(within(nueva).getByRole('button', { name: /^rectificar$/i }))
    expect(within(dialogo).getByLabelText(/motivo de la rectificación/i)).toHaveValue('')
    // La acción original no se vuelve editable: sigue como texto, marcada «Rectificada».
    expect(within(anterior).queryAllByRole('textbox')).toHaveLength(0)
    expect(anterior).toHaveTextContent('Justificación: La sonda marcó 9,1 °C durante 12 min')
    expect(within(anterior).getByText('Rectificada')).toBeInTheDocument()
  })
})

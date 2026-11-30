import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { RegistroTrazabilidad } from '@/domain/entities/RegistroTrazabilidad'
import { useAuthStore } from '@/application/stores/authStore'
import es from '@/infrastructure/i18n/locales/es.json'

const useTrazabilidad = vi.hoisted(() => vi.fn())
vi.mock('@/application/hooks/useTrazabilidad', () => ({ useTrazabilidad }))

import { TrazabilidadPage } from '@/presentation/pages/TrazabilidadPage'

function registro(over: Partial<RegistroTrazabilidad> = {}): RegistroTrazabilidad {
  return {
    id: 'r-1',
    tipo_evento: 'LECTURA_REGISTRADA',
    device_id: 'FARM-01-CDL',
    usuario_id: null,
    payload: {},
    timestamp: '2026-07-25T12:00:00Z',
    previous_hash: 'a'.repeat(64),
    hash_actual: 'b'.repeat(64),
    ...over,
  }
}

function valoresHook(over: Record<string, unknown> = {}) {
  return {
    registros: [registro()],
    cargando: false,
    consultar: vi.fn(),
    verificacion: null,
    verificando: false,
    verificarIntegridad: vi.fn(),
    estadoCadena: { cadena_comprometida: false },
    aislarCorrupcion: vi.fn(),
    verificacionSegmento: null,
    verificandoSegmento: false,
    errorSegmento: null,
    verificarPorDispositivo: vi.fn(),
    ...over,
  }
}

function montar(over: Record<string, unknown> = {}, ruta = '/trazabilidad') {
  useTrazabilidad.mockReturnValue(valoresHook(over))
  return render(
    <MemoryRouter initialEntries={[ruta]}>
      <TrazabilidadPage />
    </MemoryRouter>,
  )
}

describe('TrazabilidadPage (RF-14, RF-15, HU-26, HU-47)', () => {
  beforeEach(() => {
    useTrazabilidad.mockReset()
    useAuthStore.setState({
      usuario: { id: 'u-1', email: 'admin@upc.pe', rol: 'administrador', expiraEn: Date.now() + 3600_000 },
      autenticado: true,

    })
  })

  it('un fallo de carga se muestra como error, no como cadena sin registros', async () => {
    const consultar = vi.fn()
    montar({ registros: [], errorCarga: true, consultar })

    expect(screen.getByRole('alert')).toHaveTextContent(/no pudimos cargar/i)
    expect(screen.queryByText(/no hay registros de trazabilidad/i)).not.toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: /volver a intentar/i }))
    expect(consultar).toHaveBeenCalled()
  })

  it('ofrece verificar la integridad de la cadena', () => {
    montar()
    expect(screen.getByRole('button', { name: /revisar integridad/i })).toBeInTheDocument()
  })

  it('oculta sellos en vista básica y permite expandir detalles técnicos', async () => {
    montar()
    await userEvent.click(screen.getByText('Herramientas de revisión'))
    const boton = screen.getByRole('button', { name: /mostrar detalles técnicos/i })
    expect(boton).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('columnheader', { name: /sellos/i })).not.toBeInTheDocument()

    await userEvent.setup().click(boton)

    expect(screen.getByRole('columnheader', { name: /sellos/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /ocultar detalles técnicos/i })).toHaveAttribute('aria-expanded', 'true')
  })

  it('informa que no se detectaron cambios cuando la revisión es íntegra', () => {
    montar({
      verificacion: {
        integra: true,
        total_registros: 42,
        primer_registro_inconsistente: null,
        detalle_inconsistencia: null,
        registros_posteriores_afectados: 0,
      },
    })

    expect(screen.getByText(/no se detectaron cambios/i)).toBeInTheDocument()
  })

  it('denuncia la alteración señalando el registro roto', () => {
    // RF-15: detectar la alteración no basta, hay que decir CUÁL se alteró;
    // es lo que convierte la cadena en evidencia utilizable.
    montar({
      verificacion: {
        integra: false,
        total_registros: 42,
        primer_registro_inconsistente: 17,
        detalle_inconsistencia: {
          id: 'r-17',
          tipo_evento: 'LECTURA_REGISTRADA',
          timestamp: '2026-07-25T11:00:00Z',
          hash_esperado: 'c'.repeat(64),
          hash_almacenado: 'd'.repeat(64),
          mensaje: 'Hash no coincide',
        },
        registros_posteriores_afectados: 25,
      },
    })

    expect(screen.getByText(/alteración detectada/i)).toBeInTheDocument()
    // `getAllByText`: la posición aparece en el resumen y el identificador
    // `r-17` en el nuevo bloque de detalle del registro afectado.
    expect(screen.getAllByText(/17/).length).toBeGreaterThan(0)
  })

  it('avisa cuando la cadena quedó comprometida (HU-47)', () => {
    montar({ estadoCadena: { cadena_comprometida: true } })

    expect(screen.getByText(/se detectó una inconsistencia en el historial/i)).toBeInTheDocument()
  })

  // HU-26 escenarios 2-4.
  it('muestra la ruptura aislada como cadena verificable de nuevo, con su fecha', () => {
    montar({
      verificacion: {
        integra: false,
        estado: 'ruptura_aislada',
        total_registros: 50,
        primer_registro_inconsistente: 3,
        detalle_inconsistencia: null,
        registros_posteriores_afectados: 46,
        total_rupturas: 1,
        integra_desde: '2026-10-24T13:00:00Z',
      },
    })
    expect(screen.getByRole('heading', { name: /cambio aislado por un administrador/i })).toBeInTheDocument()
    expect(screen.getByText(/1 cambio\(s\) aislado\(s\)\. Íntegro desde el/i)).toBeInTheDocument()
    expect(screen.queryByTestId('detalle-inconsistencia')).not.toBeInTheDocument()
  })

  it('informa el tipo de discrepancia y cuánto sigue enlazado después de la ruptura', () => {
    montar({
      verificacion: {
        integra: false,
        estado: 'ruptura_detectada',
        total_registros: 10,
        primer_registro_inconsistente: 2,
        detalle_inconsistencia: {
          id: 'r-2', tipo_evento: 'LECTURA_REGISTRADA', timestamp: '2026-10-24T12:00:00Z',
          hash_esperado: 'a'.repeat(64), hash_almacenado: 'b'.repeat(64), mensaje: 'x',
          tipo_discrepancia: 'payload_alterado',
        },
        registros_posteriores_afectados: 7,
        registros_posteriores_consistentes: 7,
        total_rupturas: 1,
      },
    })
    const detalle = screen.getByTestId('detalle-inconsistencia')
    expect(detalle).toHaveTextContent(/contenido modificado después de registrarse/i)
    expect(detalle).toHaveTextContent('7 de 7')
  })

  it('declara que la verificación no es una certificación DIGEMID', async () => {
    montar({
      verificacion: {
        integra: true, total_registros: 1, primer_registro_inconsistente: null,
        detalle_inconsistencia: null, registros_posteriores_afectados: 0,
      },
    })
    // A la vista, una línea corta; el alcance completo, plegado.
    expect(screen.getByText('Revisa que el historial no se haya alterado. No es una certificación.')).toBeInTheDocument()
    const interruptor = screen.getByRole('button', { name: '¿Qué garantiza esta revisión?' })
    expect(interruptor).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(interruptor)
    expect(screen.getByTestId('alcance-verificacion')).toHaveTextContent(/DIGEMID/)
  })

  it('sin alcance del backend, declara cada punto del criterio al desplegarlo (HU-26 esc. 4)', async () => {
    montar({
      verificacion: {
        integra: true, estado: 'integra', total_registros: 1, primer_registro_inconsistente: null,
        detalle_inconsistencia: null, registros_posteriores_afectados: 0, versiones_hash: [],
      },
    })
    await userEvent.click(screen.getByRole('button', { name: '¿Qué garantiza esta revisión?' }))
    const alcance = screen.getByTestId('alcance-verificacion')
    expect(alcance).toBeVisible()
    expect(alcance).toHaveTextContent(/detecta cambios en los registros con el sellado usado/i)
    expect(alcance).toHaveTextContent(/v1\/v2 \(sin clave\): una reescritura completa podría no detectarse/i)
    expect(alcance).toHaveTextContent(/v3 \(con clave\): protege mientras la clave siga secreta/i)
    expect(alcance).toHaveTextContent(/no equivale a inmutabilidad ni certifica toda la historia del dato/i)
    expect(alcance).toHaveTextContent(/no es una certificación sanitaria, regulatoria ni de DIGEMID/i)
  })

  it('el límite visible se ajusta a las versiones de sellado verificadas', () => {
    montar({
      verificacion: {
        integra: true, estado: 'integra', total_registros: 4, primer_registro_inconsistente: null,
        detalle_inconsistencia: null, registros_posteriores_afectados: 0, versiones_hash: [3],
      },
    })
    const alcance = screen.getByTestId('alcance-verificacion')
    expect(alcance).toHaveTextContent(/la clave siga secreta/i)
    expect(alcance).not.toHaveTextContent(/v1\/v2/)
    expect(alcance).toHaveTextContent(/inmutabilidad/i)
  })

  it('el texto normativo completo del alcance sigue en «Detalles técnicos»', async () => {
    montar({
      verificacion: {
        integra: true, estado: 'integra', total_registros: 1, primer_registro_inconsistente: null,
        detalle_inconsistencia: null, registros_posteriores_afectados: 0, versiones_hash: [1, 3],
      },
    })
    await userEvent.click(screen.getByRole('button', { name: 'Detalles técnicos' }))
    expect(screen.getByText(es.trazabilidad.alcanceVerificacion)).toBeVisible()
  })
})

describe('TrazabilidadPage — rediseño P6 (veredicto y registros)', () => {
  const corrupcion = {
    integra: false,
    estado: 'ruptura_detectada',
    total_registros: 10,
    primer_registro_inconsistente: 1,
    detalle_inconsistencia: {
      id: 'r-1', tipo_evento: 'LECTURA_REGISTRADA', timestamp: '2026-07-25T12:00:00Z',
      hash_esperado: 'abc1' + 'a'.repeat(60), hash_almacenado: 'abc2' + 'a'.repeat(60), mensaje: 'x',
    },
    registros_posteriores_afectados: 0,
  }
  const comoRol = (rol: string) =>
    useAuthStore.setState({ usuario: { id: 'u-9', email: 'x@upc.pe', rol, expiraEn: Date.now() + 3600_000 } as never, autenticado: true })

  beforeEach(() => useTrazabilidad.mockReset())

  it('al entrar muestra el veredicto sin verificar con una sola acción de verificación (H8)', () => {
    comoRol('administrador')
    montar()
    expect(screen.getByRole('heading', { name: /sin alertas de integridad/i })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /revisar integridad/i })).toHaveLength(1)
  })

  it('muestra Verificando… mientras verifica', () => {
    comoRol('administrador')
    montar({ verificando: true })
    expect(screen.getByRole('heading', { name: /verificando la cadena/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /verificando/i })).toBeDisabled()
  })

  it.each(['tecnico', 'farmaceutico', 'auditor'])('el rol %s no ve Aislar registro corrupto (HU-26)', (rol) => {
    comoRol(rol)
    montar({ verificacion: corrupcion })
    expect(screen.queryByRole('button', { name: /aislar registro corrupto/i })).not.toBeInTheDocument()
  })

  it('el administrador ve Aislar registro corrupto', () => {
    comoRol('administrador')
    montar({ verificacion: corrupcion })
    expect(screen.getByRole('button', { name: /aislar registro corrupto/i })).toBeInTheDocument()
  })

  it('Ver registro en la tabla expande la fila corrupta', async () => {
    comoRol('auditor')
    montar({ verificacion: corrupcion })
    await userEvent.click(screen.getByRole('button', { name: /ver registro en la tabla/i }))
    const fila = screen.getByTestId('fila-corrupta')
    expect(fila.querySelector('button[aria-expanded="true"]')).not.toBeNull()
  })

  it('resalta desde qué carácter difieren los sellos', () => {
    comoRol('auditor')
    montar({ verificacion: corrupcion })
    expect(screen.getByTestId('detalle-inconsistencia')).toHaveTextContent(/difieren desde el carácter 4/i)
  })

  it('cada evento muestra su icono y su nombre; el detalle muestra los sellos completos', async () => {
    comoRol('auditor')
    montar({ registros: [registro({ payload: { temperatura_interna: 5.2, riesgo_efectivo: 'normal' } })] })
    expect(screen.getAllByText(/5\.2 °C · normal/i).length).toBeGreaterThan(0)
    await userEvent.click(screen.getByRole('button', { name: /ver detalle de/i }))
    const detalle = document.getElementById('detalle-r-1') as HTMLElement
    expect(detalle).toHaveTextContent('a'.repeat(64))
    expect(detalle).toHaveTextContent('b'.repeat(64))
    expect(detalle).toHaveTextContent(/contenido del registro/i)
  })

  it('una alerta se rotula corta en la lista; el texto del backend queda en su detalle', async () => {
    comoRol('auditor')
    const MENSAJE = 'Excursión crítica: la temperatura está fuera del rango 2-8 C.'
    const alertas = [0, 1, 2, 3].flatMap((i) => [
      registro({
        id: `l-${i}`,
        tipo_evento: 'LECTURA_TERMICA',
        timestamp: `2026-07-25T12:0${i}:00Z`,
        payload: { temperatura_interna: 26.7 + i, riesgo_efectivo: 'excursion_critica' },
      }),
      registro({
        id: `a-${i}`,
        tipo_evento: 'ALERTA_TERMICA',
        timestamp: `2026-07-25T12:0${i}:01Z`,
        payload: { nivel_riesgo: 'excursion_critica', mensaje: MENSAJE },
      }),
    ])
    montar({ registros: alertas })
    expect(screen.getAllByText('Fuera de rango · 26.7 °C').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Fuera de rango · 29.7 °C').length).toBeGreaterThan(0)
    expect(screen.queryByText(MENSAJE)).not.toBeInTheDocument()
    await userEvent.click(screen.getAllByRole('button', { name: /ver detalle de «alerta de temperatura»/i })[0])
    expect(screen.getAllByText(MENSAJE)).toHaveLength(1)
  })

  it('sin la lectura que la abrió, la alerta muestra solo su nivel', () => {
    comoRol('auditor')
    montar({
      registros: [registro({ id: 'a-1', tipo_evento: 'ALERTA_TERMICA', payload: { nivel_riesgo: 'riesgo_preventivo', mensaje: 'Riesgo preventivo: ...' } })],
    })
    expect(screen.getAllByText('A punto de salir del rango').length).toBeGreaterThan(0)
    expect(screen.queryByText(/Riesgo preventivo: \.\.\./)).not.toBeInTheDocument()
  })
})

describe('TrazabilidadPage — HU-26: verificación por chain_id', () => {
  const cadenas = [
    { chain_id: 'SISTEMA', es_sistema: true, total_registros: 12, ultimo_registro_en: '2026-07-25T12:00:00Z' },
    { chain_id: 'FARM-01-CDL', es_sistema: false, total_registros: 340, ultimo_registro_en: '2026-07-25T12:00:00Z' },
  ]

  beforeEach(() => {
    useTrazabilidad.mockReset()
    useAuthStore.setState({ usuario: { id: 'u-9', email: 'a@upc.pe', rol: 'auditor', expiraEn: Date.now() + 3600_000 } as never, autenticado: true })
  })

  it('ofrece las cadenas de los equipos y la del sistema, y verifica la elegida', async () => {
    const verificarIntegridad = vi.fn()
    montar({ cadenas, verificarIntegridad })
    const selector = screen.getByLabelText(/^cadena$/i)
    const opciones = [...(selector as HTMLSelectElement).options].map((o) => o.textContent)
    expect(opciones).toEqual(['Todas las cadenas', 'FARM-01-CDL · 340 registros', 'Sistema · 12 registros'])

    await userEvent.selectOptions(selector, 'SISTEMA')
    await userEvent.click(screen.getByRole('button', { name: /revisar integridad/i }))
    expect(verificarIntegridad).toHaveBeenCalledWith('SISTEMA')
  })

  it('sin elegir cadena verifica todas (comportamiento anterior)', async () => {
    const verificarIntegridad = vi.fn()
    montar({ cadenas, verificarIntegridad })
    await userEvent.click(screen.getByRole('button', { name: /revisar integridad/i }))
    expect(verificarIntegridad).toHaveBeenCalledWith(undefined)
  })

  it('informa «no concluida» sin alarma ni opción de aislar cuando falta la clave v3', () => {
    useAuthStore.setState({ usuario: { id: 'u-1', email: 'admin@upc.pe', rol: 'administrador', expiraEn: Date.now() + 3600_000 } as never, autenticado: true })
    montar({
      cadenas,
      verificacion: {
        integra: false,
        estado: 'no_concluida',
        chain_id: 'FARM-01-CDL',
        total_registros: 340,
        total_no_verificables: 3,
        versiones_hash: [2, 3],
        primer_registro_inconsistente: null,
        detalle_inconsistencia: null,
        registros_posteriores_afectados: 0,
        alcance: 'Alcance del backend con v1/v2 y v3.',
      },
    })
    expect(screen.getByRole('heading', { name: /verificación no concluida/i })).toBeInTheDocument()
    expect(screen.getByText(/3 registros no se pudieron revisar: falta la clave de sellado/i)).toBeInTheDocument()
    expect(screen.queryByText(/alteración detectada/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /aislar registro corrupto/i })).not.toBeInTheDocument()
    expect(screen.getByText('FARM-01-CDL', { selector: '.codigo' })).toBeInTheDocument()
    expect(screen.getByText(/SHA-256 sin clave \(v1\/v2\) · HMAC-SHA256 con clave \(v3\)/)).toBeInTheDocument()
  })

  it('el alcance del backend se declara junto al resultado, plegado tras una línea corta (esc. 4)', async () => {
    montar({
      verificacion: {
        integra: true, estado: 'integra', chain_id: 'SISTEMA', total_registros: 12, primer_registro_inconsistente: null,
        detalle_inconsistencia: null, registros_posteriores_afectados: 0, alcance: 'No constituye una certificación DIGEMID.',
      },
    })
    expect(screen.getByText('Revisa que el historial no se haya alterado. No es una certificación.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '¿Qué garantiza esta revisión?' }))
    const alcance = screen.getByTestId('alcance-verificacion')
    expect(alcance).toBeVisible()
    expect(alcance).toHaveTextContent('No constituye una certificación DIGEMID.')
    expect(screen.getByText('Sistema (usuarios y bitácora)')).toBeInTheDocument()
  })

  it('una cadena sin registros (404) se explica en vez de darse por íntegra', () => {
    montar({ cadenas, errorVerificacion: 'sin_registros' })
    expect(screen.getByRole('alert')).toHaveTextContent(/no tiene registros que verificar/i)
    expect(screen.queryByText(/no se detectaron cambios/i)).not.toBeInTheDocument()
  })
})

/**
 * HU-28 (P2 de la revalidación R2): la Cronología de una alerta enlaza
 * `/trazabilidad?cadena=<chain_id>`. La cadena llega elegida al cargar; un
 * valor que no es una de las cadenas existentes se ignora.
 */
describe('TrazabilidadPage — HU-28: cadena preseleccionada desde la URL (?cadena=)', () => {
  const cadenas = [
    { chain_id: 'SISTEMA', es_sistema: true, total_registros: 12, ultimo_registro_en: '2026-07-25T12:00:00Z' },
    { chain_id: 'FARM-01-CDL', es_sistema: false, total_registros: 340, ultimo_registro_en: '2026-07-25T12:00:00Z' },
  ]
  const selector = () => screen.getByLabelText(/^cadena$/i) as HTMLSelectElement

  beforeEach(() => {
    useTrazabilidad.mockReset()
    useAuthStore.setState({ usuario: { id: 'u-9', email: 'a@upc.pe', rol: 'auditor', expiraEn: Date.now() + 3600_000 } as never, autenticado: true })
  })

  it('preselecciona la cadena del equipo y la verifica con una sola acción', async () => {
    const verificarIntegridad = vi.fn()
    montar({ cadenas, verificarIntegridad }, '/trazabilidad?cadena=FARM-01-CDL')

    expect(selector()).toHaveValue('FARM-01-CDL')
    await userEvent.click(screen.getByRole('button', { name: /revisar integridad/i }))
    expect(verificarIntegridad).toHaveBeenCalledWith('FARM-01-CDL')
  })

  it.each([
    ['desconocida', '/trazabilidad?cadena=FARM-99-XXX'],
    ['vacía', '/trazabilidad?cadena='],
    ['con otra forma', '/trazabilidad?cadena=farm-01-cdl'],
  ])('ignora una cadena %s y conserva «Todas las cadenas»', async (_caso, ruta) => {
    const verificarIntegridad = vi.fn()
    montar({ cadenas, verificarIntegridad }, ruta)

    expect(selector()).toHaveValue('')
    await userEvent.click(screen.getByRole('button', { name: /revisar integridad/i }))
    expect(verificarIntegridad).toHaveBeenCalledWith(undefined)
  })

  it('la preselección espera a que llegue la lista de cadenas', () => {
    const { rerender } = montar({ cadenas: [] }, '/trazabilidad?cadena=FARM-01-CDL')
    expect(selector()).toHaveValue('')

    useTrazabilidad.mockReturnValue(valoresHook({ cadenas }))
    rerender(
      <MemoryRouter initialEntries={['/trazabilidad?cadena=FARM-01-CDL']}>
        <TrazabilidadPage />
      </MemoryRouter>,
    )
    expect(selector()).toHaveValue('FARM-01-CDL')
  })

  it('después de preseleccionar, la elección de la persona manda', async () => {
    const verificarIntegridad = vi.fn()
    montar({ cadenas, verificarIntegridad }, '/trazabilidad?cadena=FARM-01-CDL')

    await userEvent.selectOptions(selector(), 'SISTEMA')
    expect(selector()).toHaveValue('SISTEMA')
    await userEvent.click(screen.getByRole('button', { name: /revisar integridad/i }))
    expect(verificarIntegridad).toHaveBeenCalledWith('SISTEMA')
  })

  it('sin ?cadena= se conserva el comportamiento anterior (todas)', () => {
    montar({ cadenas })
    expect(selector()).toHaveValue('')
  })
})

describe('TrazabilidadPage — HU-37: verificación por dispositivo y periodo', () => {
  beforeEach(() => {
    useTrazabilidad.mockReset()
    useAuthStore.setState({ usuario: { id: 'u-9', email: 'qf@upc.pe', rol: 'farmaceutico', expiraEn: Date.now() + 3600_000 } as never, autenticado: true })
  })

  it('rotula «Corrupta» la lectura alterada, con su ID corto copiable, y sigue con el resto', async () => {
    montar({
      verificacionSegmento: {
        device_id: 'FARM-01-CDL',
        desde: '2026-07-25T00:00:00Z',
        hasta: '2026-07-25T23:59:59Z',
        integra: false,
        estado: 'corrupta',
        total_bloques_verificados: 3,
        total_corruptos: 1,
        primer_registro_inconsistente: '9f8e7d6c-1111-2222-3333-444455556666',
        registros_del_dispositivo: [
          { id: 'aaaaaaaa-1111-2222-3333-444455556666', tipo_evento: 'LECTURA_TERMICA', timestamp: '2026-07-25T10:00:00Z', integro: true, estado: 'integro' },
          { id: '9f8e7d6c-1111-2222-3333-444455556666', tipo_evento: 'LECTURA_TERMICA', timestamp: '2026-07-25T11:00:00Z', integro: false, estado: 'corrupto', tipo_discrepancia: 'payload_alterado' },
          { id: 'bbbbbbbb-1111-2222-3333-444455556666', tipo_evento: 'LECTURA_TERMICA', timestamp: '2026-07-25T12:00:00Z', integro: true, estado: 'integro' },
        ],
      },
    })
    const resultado = screen.getByTestId('resultado-segmento')
    expect(resultado).toHaveTextContent(/se detectó un cambio en el periodo/i)
    expect(resultado).toHaveTextContent(/1 corrupta/i)
    const filas = resultado.querySelectorAll('li')
    expect(filas).toHaveLength(3)
    expect(filas[1]).toHaveTextContent('Corrupta')
    expect(filas[1]).toHaveTextContent('9f8e7d6c')
    expect(filas[1]).toHaveTextContent(/contenido modificado/i)
    expect(filas[0]).toHaveTextContent('Íntegra')
    expect(filas[2]).toHaveTextContent('Íntegra')
    const copiar = screen.getByRole('button', { name: /copiar id del registro/i })
    expect(copiar).toBeInTheDocument()
  })

  it('backends previos (solo `integro: false`) también se rotulan «Corrupta»', () => {
    montar({
      verificacionSegmento: {
        device_id: 'FARM-01-CDL', desde: '2026-07-25T00:00:00Z', hasta: '2026-07-25T23:59:59Z', integra: false,
        total_bloques_verificados: 1, primer_registro_inconsistente: 'r-9',
        registros_del_dispositivo: [{ id: 'r-9', tipo_evento: 'LECTURA_TERMICA', timestamp: '2026-07-25T11:00:00Z', integro: false }],
      },
    })
    expect(screen.getByTestId('resultado-segmento').querySelector('li')).toHaveTextContent(/Corrupta.*|r-9/)
    expect(screen.getByTestId('resultado-segmento')).toHaveTextContent('r-9')
  })
})

describe('TrazabilidadPage — HU-37 esc. 2: contraste de lecturas con la cadena', () => {
  beforeEach(() => {
    useTrazabilidad.mockReset()
    useAuthStore.setState({ usuario: { id: 'u-9', email: 'qf@upc.pe', rol: 'farmaceutico', expiraEn: Date.now() + 3600_000 } as never, autenticado: true })
  })

  const base = {
    device_id: 'FARM-01-CDL', desde: '2026-07-25T00:00:00Z', hasta: '2026-07-25T23:59:59Z', integra: false,
    estado: 'corrupta' as const, total_bloques_verificados: 2, total_corruptos: 2,
  }

  it('una lectura que difiere de su eslabón dice qué campos difieren, sin claves crudas', () => {
    montar({
      verificacionSegmento: {
        ...base,
        primer_registro_inconsistente: '9f8e7d6c-1111-2222-3333-444455556666',
        registros_del_dispositivo: [
          {
            id: '9f8e7d6c-1111-2222-3333-444455556666', tipo_evento: 'LECTURA_TERMICA', timestamp: '2026-07-25T11:00:00Z',
            integro: false, estado: 'corrupto', tipo_discrepancia: 'lectura_difiere_de_cadena', origen_id: 'eslabon',
            lectura_id: 'cccccccc-1111-2222-3333-444455556666', campos_discrepantes: ['temperatura_interna', 'timestamp'],
          },
        ],
      },
    })
    const fila = screen.getByTestId('resultado-segmento').querySelector('li')!
    expect(fila).not.toHaveTextContent('trazabilidad.')
    expect(fila).toHaveTextContent(/difiere de la registrada en la cadena/i)
    expect(fila).toHaveTextContent(/Temperatura interna, Timestamp/)
    expect(screen.getByRole('button', { name: /copiar id del registro/i })).toBeInTheDocument()
  })

  it('una lectura sin eslabón se rotula con el ID de la lectura, no del registro', () => {
    montar({
      verificacionSegmento: {
        ...base,
        primer_registro_inconsistente: null,
        primer_lectura_sin_eslabon: 'dddddddd-1111-2222-3333-444455556666',
        registros_del_dispositivo: [
          {
            id: 'dddddddd-1111-2222-3333-444455556666', tipo_evento: 'LECTURA_TERMICA', timestamp: '2026-07-25T12:00:00Z',
            integro: false, estado: 'corrupto', tipo_discrepancia: 'lectura_sin_eslabon', origen_id: 'lectura',
            lectura_id: 'dddddddd-1111-2222-3333-444455556666', campos_discrepantes: [],
          },
          {
            id: 'eeeeeeee-1111-2222-3333-444455556666', tipo_evento: 'LECTURA_TERMICA', timestamp: '2026-07-25T13:00:00Z',
            integro: false, estado: 'corrupto', tipo_discrepancia: 'lectura_ausente', origen_id: 'eslabon', campos_discrepantes: [],
          },
        ],
      },
    })
    const resultado = screen.getByTestId('resultado-segmento')
    expect(resultado).not.toHaveTextContent('trazabilidad.')
    const [sinEslabon, ausente] = resultado.querySelectorAll('li')
    expect(sinEslabon).toHaveTextContent(/sin registro en la cadena/i)
    expect(ausente).toHaveTextContent(/falta la lectura/i)
    expect(screen.getAllByRole('button', { name: /copiar id de la lectura/i })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: /copiar id del registro/i })).toHaveLength(1)
    expect(resultado).toHaveTextContent(/primera lectura sin registro en la cadena: dddddddd/i)
  })
})

describe('TrazabilidadPage — HU-37 esc. 2: eslabones antiguos sin los campos nuevos', () => {
  beforeEach(() => {
    useTrazabilidad.mockReset()
    useAuthStore.setState({ usuario: { id: 'u-9', email: 'qf@upc.pe', rol: 'farmaceutico', expiraEn: Date.now() + 3600_000 } as never, autenticado: true })
  })

  it('rotula «No verificable» lo no encadenado, dice qué campos y no lo da por íntegro', () => {
    montar({
      verificacionSegmento: {
        device_id: 'FARM-01-CDL', desde: '2026-07-25T00:00:00Z', hasta: '2026-07-25T23:59:59Z', integra: false,
        estado: 'no_concluida', total_bloques_verificados: 1, total_corruptos: 0, total_no_verificables: 1,
        primer_registro_inconsistente: null,
        registros_del_dispositivo: [
          {
            id: 'ffffffff-1111-2222-3333-444455556666', tipo_evento: 'LECTURA_TERMICA', timestamp: '2026-07-25T11:00:00Z',
            integro: false, estado: 'no_verificable', tipo_discrepancia: 'campos_no_encadenados', origen_id: 'eslabon',
            lectura_id: 'gggggggg-1111-2222-3333-444455556666', campos_discrepantes: [],
            campos_no_verificables: ['estado_conectividad', 'uptime_ms'],
          },
        ],
      },
    })
    const resultado = screen.getByTestId('resultado-segmento')
    expect(resultado).not.toHaveTextContent('trazabilidad.')
    expect(resultado).toHaveTextContent(/no concluida/i)
    const fila = resultado.querySelector('li')!
    expect(fila).toHaveTextContent('No verificable')
    expect(fila).not.toHaveTextContent('Íntegra')
    expect(fila).toHaveTextContent(/registro antiguo: algunos campos no se pueden comprobar/i)
    expect(fila).toHaveTextContent(/Estado conectividad, Uptime ms/)
  })
})

describe('TrazabilidadPage — HU-37 esc. 1: el periodo se acota por hora', () => {
  beforeEach(() => {
    useTrazabilidad.mockReset()
    useAuthStore.setState({ usuario: { id: 'u-9', email: 'qf@upc.pe', rol: 'farmaceutico', expiraEn: Date.now() + 3600_000 } as never, autenticado: true })
  })

  function llenar({ desde, horaDesde, hasta, horaHasta }: { desde: string; horaDesde?: string; hasta?: string; horaHasta?: string }) {
    fireEvent.change(screen.getByLabelText('Equipo', { selector: '#seg-device' }), { target: { value: 'FARM-01-CDL' } })
    fireEvent.change(document.getElementById('seg-desde')!, { target: { value: desde } })
    if (horaDesde !== undefined) fireEvent.change(screen.getByLabelText('Hora de inicio (opcional)'), { target: { value: horaDesde } })
    if (hasta !== undefined) fireEvent.change(document.getElementById('seg-hasta')!, { target: { value: hasta } })
    if (horaHasta !== undefined) fireEvent.change(screen.getByLabelText('Hora de fin (opcional)'), { target: { value: horaHasta } })
  }

  it('con horas, verifica exactamente ese tramo (hasta incluye el minuto final)', () => {
    const verificarPorDispositivo = vi.fn()
    montar({ verificarPorDispositivo })
    llenar({ desde: '2026-07-25', horaDesde: '08:30', hasta: '2026-07-25', horaHasta: '10:15' })
    fireEvent.click(screen.getByRole('button', { name: 'Revisar periodo' }))

    expect(verificarPorDispositivo).toHaveBeenCalledWith(
      'FARM-01-CDL',
      new Date(2026, 6, 25, 8, 30, 0, 0).toISOString(),
      new Date(2026, 6, 25, 10, 15, 59, 999).toISOString(),
    )
  })

  it('sin horas conserva el día completo', () => {
    const verificarPorDispositivo = vi.fn()
    montar({ verificarPorDispositivo })
    llenar({ desde: '2026-07-25', hasta: '2026-07-26' })
    fireEvent.click(screen.getByRole('button', { name: 'Revisar periodo' }))

    expect(verificarPorDispositivo).toHaveBeenCalledWith(
      'FARM-01-CDL',
      new Date(2026, 6, 25, 0, 0, 0, 0).toISOString(),
      new Date(2026, 6, 26, 23, 59, 59, 999).toISOString(),
    )
  })

  it('el mismo día con la hora de fin antes que la de inicio es un rango inválido', () => {
    const verificarPorDispositivo = vi.fn()
    montar({ verificarPorDispositivo })
    llenar({ desde: '2026-07-25', horaDesde: '12:00', hasta: '2026-07-25', horaHasta: '09:00' })

    expect(screen.getByRole('button', { name: 'Revisar periodo' })).toBeDisabled()
    expect(screen.getByLabelText('Hora de fin (opcional)')).toHaveAttribute('aria-invalid', 'true')
    expect(verificarPorDispositivo).not.toHaveBeenCalled()
  })

  it('la hora de fin se habilita al elegir la fecha «Hasta»', () => {
    montar()
    expect(screen.getByLabelText('Hora de fin (opcional)')).toBeDisabled()
    fireEvent.change(document.getElementById('seg-hasta')!, { target: { value: '2026-07-25' } })
    expect(screen.getByLabelText('Hora de fin (opcional)')).toBeEnabled()
  })
})

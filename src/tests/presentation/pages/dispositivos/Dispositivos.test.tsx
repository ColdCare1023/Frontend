import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Dispositivo } from '@/domain/entities/Dispositivo'
import i18n from '@/infrastructure/i18n'

const useDispositivos = vi.hoisted(() => vi.fn())
vi.mock('@/application/hooks/useDispositivos', () => ({ useDispositivos }))
vi.mock('@/infrastructure/api/apiClient', () => ({
  apiClient: { get: vi.fn().mockResolvedValue({ data: [] }) },
  API_BASE_URL: '',
  getAccessToken: () => null,
}))
// La lista y el detalle escuchan el tiempo real (tendencias, curva, actividad).
vi.mock('@/infrastructure/sse/sseClient', () => ({
  suscribirseTiempoReal: () => () => {},
  suscribirseLecturas: () => () => {},
}))

import { DetalleDispositivoPage } from '@/presentation/pages/dispositivos/DetalleDispositivoPage'
import { DispositivosLayout } from '@/presentation/pages/dispositivos/DispositivosLayout'
import { ListaDispositivosPage } from '@/presentation/pages/dispositivos/ListaDispositivosPage'
import { estadoVisualEquipo, rangoAtencion, resumenFlota } from '@/presentation/pages/dispositivos/estadoEquipo'

function dispositivo(over: Partial<Dispositivo> = {}): Dispositivo {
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
    fecha_instalacion: null,
    instalado_por: null,
    observaciones_instalacion: null,
    responsable_nombre: null,
    responsable_email: null,
    responsable_telefono: null,
    ...over,
  }
}

function montar(dispositivos: Dispositivo[], extra: Record<string, unknown> = {}, ruta = '/dispositivos') {
  useDispositivos.mockReturnValue({
    dispositivos,
    cargando: false,
    errorCarga: false,
    consultar: vi.fn(),
    darDeBaja: vi.fn(),
    registrarCalibracion: vi.fn(),
    actualizarInstalacion: vi.fn(),
    actualizarResponsable: vi.fn(),
    obtenerHistorialConfiguracion: vi.fn().mockResolvedValue([]),
    registrarDispositivo: vi.fn(),
    rotarCredencial: vi.fn(),
    revocarCredencial: vi.fn(),
    confirmarBroker: vi.fn(),
    reenviarDesafio: vi.fn(),
    simularEscenario: vi.fn(),
    ...extra,
  })
  return render(
    <MemoryRouter initialEntries={[ruta]}>
      <Routes>
        <Route path="/dispositivos" element={<DispositivosLayout />}>
          <Route index element={<ListaDispositivosPage />} />
          <Route path=":deviceId" element={<DetalleDispositivoPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  )
}

describe('estado de equipo (SPEC P5b §5.4)', () => {
  it('el nodo en línea conserva el valor antiguo como histórico al vencer su intervalo', () => {
    const d = dispositivo({ estado_operativo: 'OPERATIVO', estado_conectividad: 'online', umbral_sin_datos_segundos: 30 })
    const timestamp = '2026-11-18T10:00:00Z'
    const lectura = { temperatura: 1.2, riesgo: 'excursion_critica' as const, timestamp }
    expect(estadoVisualEquipo(d, lectura, Date.parse(timestamp) + 29_000)).toBe('critico')
    expect(estadoVisualEquipo(d, lectura, Date.parse(timestamp) + 30_000)).toBe('sin_datos')
  })

  it('prioriza la telemetría retenida sobre cualquier otro estado', () => {
    expect(estadoVisualEquipo(dispositivo({ rotacion_por_compromiso: true, estado_operativo: 'SIN_DATOS' }))).toBe('retenida')
  })

  it('sin datos no se pinta como excursión (HU-54)', () => {
    const d = dispositivo({ estado_operativo: 'SIN_DATOS' })
    expect(estadoVisualEquipo(d, { temperatura: 12, riesgo: 'excursion_critica', timestamp: '2026-01-01T00:00:00Z' })).toBe('sin_datos')
  })

  it('un equipo dado de baja se ordena al final', () => {
    const baja = dispositivo({ activo: false })
    const normal = dispositivo({ ultimo_reporte_en: '2026-01-01T00:00:00Z' })
    expect(rangoAtencion(baja, estadoVisualEquipo(baja))).toBeGreaterThan(rangoAtencion(normal, estadoVisualEquipo(normal)))
  })

  it('resumenFlota cuenta sin datos solo en equipos activos', () => {
    const r = resumenFlota([dispositivo({ estado_operativo: 'SIN_DATOS' }), dispositivo({ id: 'B', activo: false, estado_operativo: 'SIN_DATOS' })])
    expect(r.sinDatos).toBe(1)
    expect(r.deBaja).toBe(1)
  })
})

describe('Lista de dispositivos (HU-43, RF-18)', () => {
  beforeEach(() => useDispositivos.mockReset())

  it('un fallo de carga se muestra como error, no como «no hay dispositivos»', async () => {
    const consultar = vi.fn()
    montar([], { errorCarga: true, consultar })

    expect(screen.getByRole('alert')).toHaveTextContent(/no pudimos cargar/i)
    expect(screen.queryByText(/no hay equipos/i)).not.toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: /volver a intentar/i }))
    expect(consultar).toHaveBeenCalled()
  })

  it('mantiene el problema de conexión visible y permite consultar la telemetría completa', async () => {
    montar([dispositivo({ id: 'FARM-01-CDL', estado_conectividad: 'online' }), dispositivo({ id: 'FARM-02-CDL', estado_conectividad: 'offline' })])
    const tendencias = screen.getByRole('button', { name: i18n.t('lectura.tendenciasEquipo') })
    expect(tendencias).toHaveAttribute('aria-pressed', 'false')
    const lista = screen.getByRole('list', { name: i18n.t('dispositivos.lista.etiqueta') })
    const offline = within(lista).getByRole('link', { name: /FARM-02-CDL/ }).closest('li')!
    expect(offline.textContent).toMatch(/sin conexi[oó]n/i)
    await userEvent.click(tendencias)
    expect(tendencias).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getAllByText('En línea').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Sin conexión').length).toBeGreaterThan(0)
  })

  it('marca visiblemente un dispositivo dado de baja', () => {
    montar([dispositivo({ activo: false, motivo_baja: 'falla_hardware', dado_de_baja_en: '2026-10-01T10:00:00Z' })])
    expect(screen.getAllByText(/dado de baja/i).length).toBeGreaterThan(0)
    expect(screen.getByText(/Falla de hardware/)).toBeInTheDocument()
  })

  it('avisa cuando no hay dispositivos y ofrece registrar el primero', () => {
    montar([])
    expect(screen.getByText(/no hay equipos/i)).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /Registrar equipo/ }).length).toBeGreaterThanOrEqual(2)
  })

  it('ordena primero los equipos que requieren atención', () => {
    montar([
      dispositivo({ id: 'FARM-01-CDL', ultimo_reporte_en: '2026-01-01T00:00:00Z' }),
      dispositivo({ id: 'FARM-02-CDL', estado_operativo: 'SIN_DATOS' }),
    ])
    const enlaces = within(screen.getByRole('list', { name: 'Equipos de medición' })).getAllByRole('link')
    expect(enlaces[0]).toHaveTextContent('FARM-02-CDL')
  })

  it('Confirmar en la fila pide nota opcional y confirma (HU-43/44)', async () => {
    const confirmarBroker = vi.fn().mockResolvedValue('ok')
    montar([dispositivo({ broker_pendiente: 'aprovisionar' })], { confirmarBroker })
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Confirmar en la consola: FARM-01-CDL' }))
    await user.type(screen.getByLabelText(/nota/i), 'Usuario creado')
    await user.click(screen.getByRole('button', { name: /^Confirmar en la consola$|^Confirmar$/ }))
    expect(confirmarBroker).toHaveBeenCalledWith('FARM-01-CDL', 'Usuario creado')
  })

  it('HU-44: «Verificar» de la fila no se repite mientras el anterior está en curso', async () => {
    let terminar: (valor: string) => void = () => {}
    const reenviarDesafio = vi.fn(() => new Promise<string>((resolver) => { terminar = resolver }))
    montar([dispositivo({ posesion_pendiente: true, rotacion_por_compromiso: true })], { reenviarDesafio })
    const user = userEvent.setup()
    const boton = screen.getByRole('button', { name: 'Volver a verificar: FARM-01-CDL' })
    await user.click(boton)
    expect(boton).toBeDisabled()
    await user.click(boton)
    expect(reenviarDesafio).toHaveBeenCalledTimes(1)
    terminar('ok')
  })

  it('el menú Opciones solo lleva accesos a las pestañas', async () => {
    montar([dispositivo()])
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /Opciones: FARM-01-CDL/ }))
    expect(await screen.findByRole('menuitem', { name: 'Calibración' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Seguridad' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /Dar de baja|Anular/ })).toBeNull()
  })

  it('filtro Con atención y búsqueda por código o ubicación', async () => {
    montar([
      dispositivo({ id: 'FARM-01-CDL', ubicacion: 'Almacén', ultimo_reporte_en: '2026-01-01T00:00:00Z' }),
      dispositivo({ id: 'FARM-02-CDL', ubicacion: 'Cámara', estado_operativo: 'SIN_DATOS' }),
    ])
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /Con atención/ }))
    const lista = screen.getByRole('list', { name: 'Equipos de medición' })
    expect(within(lista).queryByText('FARM-01-CDL')).toBeNull()
    await user.click(screen.getByRole('button', { name: /^Todos/ }))
    await user.type(screen.getByRole('searchbox', { name: 'Buscar equipos' }), 'almacen')
    expect(within(lista).getByText('FARM-01-CDL')).toBeInTheDocument()
    expect(within(lista).queryByText('FARM-02-CDL')).toBeNull()
  })
})

describe('Detalle de dispositivo (pestañas)', () => {
  beforeEach(() => useDispositivos.mockReset())

  it('abre la pestaña de ?tab y la cambia con flechas', async () => {
    montar([dispositivo()], {}, '/dispositivos/FARM-01-CDL?tab=calibracion')
    const tab = screen.getByRole('tab', { name: /Calibración/ })
    expect(tab).toHaveAttribute('aria-selected', 'true')
    tab.focus()
    await userEvent.setup().keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'Ubicación' })).toHaveAttribute('aria-selected', 'true')
  })

  it('sin lectura en vivo, un último reporte vencido no se muestra «En rango»', () => {
    const viejo = new Date(Date.now() - 10 * 60_000).toISOString()
    montar(
      [dispositivo({ estado_operativo: 'OPERATIVO', umbral_sin_datos_segundos: 30, ultimo_reporte_en: viejo })],
      {},
      '/dispositivos/FARM-01-CDL',
    )
    const encabezado = screen.getByRole('heading', { level: 1 }).closest('header')!
    expect(encabezado).toHaveTextContent(i18n.t('dispositivos.estadoEquipo.sin_datos'))
    expect(encabezado).not.toHaveTextContent(i18n.t('dispositivos.estadoEquipo.normal'))
  })

  it('con un último reporte reciente el encabezado dice «En rango»', () => {
    montar(
      [dispositivo({ estado_operativo: 'OPERATIVO', umbral_sin_datos_segundos: 600, ultimo_reporte_en: new Date().toISOString() })],
      {},
      '/dispositivos/FARM-01-CDL',
    )
    const encabezado = screen.getByRole('heading', { level: 1 }).closest('header')!
    expect(encabezado).toHaveTextContent(i18n.t('dispositivos.estadoEquipo.normal'))
  })

  it('equipo inexistente muestra no encontrado con regreso', () => {
    montar([dispositivo()], {}, '/dispositivos/NO-EXISTE')
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('No encontramos el equipo NO-EXISTE')
    expect(screen.getByRole('link', { name: 'Volver a equipos' })).toHaveAttribute('href', '/dispositivos')
  })

  it('prioriza el nombre y conserva el código y el firmware en los detalles de Configuración', async () => {
    montar([dispositivo()], {}, '/dispositivos/FARM-01-CDL?tab=configuracion')
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Refrigerador principal')
    const ficha = screen.getByText('1.0.0').closest('details')!
    expect(ficha).toHaveTextContent('FARM-01-CDL')
    expect(ficha.open).toBe(false)
    await userEvent.click(ficha.querySelector('summary')!)
    expect(ficha.open).toBe(true)
    expect(screen.getByText('1.0.0')).toBeVisible()
  })

  it('HU-30: la fecha de calibración usa el selector, es obligatoria y viaja como yyyy-MM-dd', async () => {
    const registrarCalibracion = vi.fn().mockResolvedValue('ok')
    montar([dispositivo()], { registrarCalibracion }, '/dispositivos/FARM-01-CDL?tab=calibracion&accion=registrar')
    const user = userEvent.setup()
    const certificado = screen.getByLabelText('N.° de certificado')
    await user.clear(certificado)
    await user.type(certificado, 'CAL-QA-1')
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    const fecha = screen.getByLabelText('Fecha de calibración')
    expect(registrarCalibracion).not.toHaveBeenCalled()
    expect(fecha).toHaveAttribute('aria-invalid', 'true')
    expect(fecha).toHaveFocus()

    await user.type(fecha, '2026-10-27')
    await user.type(screen.getByLabelText('Vencimiento del certificado'), '2027-04-30')
    const margen = screen.getByLabelText('Avisar antes (días)')
    await user.clear(margen)
    await user.type(margen, '45')
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(registrarCalibracion).toHaveBeenCalledWith('FARM-01-CDL', '2026-10-27', 'CAL-QA-1', '', '2027-04-30', 45)
  })

  it('HU-51: editar ubicación guarda y anuncia el resultado', async () => {
    const actualizarInstalacion = vi.fn().mockResolvedValue('ok')
    montar([dispositivo()], { actualizarInstalacion }, '/dispositivos/FARM-01-CDL?tab=ubicacion')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Editar ubicación de FARM-01-CDL' }))
    const ubicacion = screen.getByLabelText('Ubicación', { selector: 'input' })
    await user.clear(ubicacion)
    await user.type(ubicacion, 'Almacén QA')
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(actualizarInstalacion).toHaveBeenCalledWith('FARM-01-CDL', 'Almacén QA', '', '')
    expect(await screen.findByRole('status')).toHaveTextContent('Instalación actualizada correctamente.')
  })

  it('HU-53: el responsable no pide ni muestra teléfono (SMS fuera de alcance) y conserva el registrado', async () => {
    const actualizarResponsable = vi.fn().mockResolvedValue('ok')
    montar(
      [dispositivo({ responsable_nombre: 'QF Ana', responsable_email: 'ana@farmacia.pe', responsable_telefono: '+51999999999' })],
      { actualizarResponsable },
      '/dispositivos/FARM-01-CDL?tab=ubicacion',
    )
    expect(screen.queryByText('+51999999999')).not.toBeInTheDocument()
    expect(screen.queryByText(/SMS/)).not.toBeInTheDocument()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Editar responsable de FARM-01-CDL' }))
    expect(screen.queryByLabelText(/teléfono/i)).not.toBeInTheDocument()
    expect(screen.getByText(/recibe por correo los avisos/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    // Guardar no borra un teléfono ya registrado (el PATCH lo reemplazaría por null).
    expect(actualizarResponsable).toHaveBeenCalledWith('FARM-01-CDL', 'QF Ana', 'ana@farmacia.pe', '+51999999999')
  })

  it('pide motivo para rotar y muestra el token una sola vez', async () => {
    const rotarCredencial = vi.fn().mockResolvedValue({
      device_id: 'FARM-01-CDL', token: 'token-visible-una-vez', generado_en: '2026-10-21T10:00:00Z', sesion_broker_cerrada: true,
    })
    montar([dispositivo({ mqtt_token_activo: true })], { rotarCredencial }, '/dispositivos/FARM-01-CDL?tab=seguridad')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Cambiar clave' }))
    const enviar = screen.getAllByRole('button', { name: 'Cambiar clave' }).at(-1)!
    expect(enviar).toBeDisabled()
    await user.type(screen.getByLabelText('Motivo'), 'Rotación periódica')
    await user.selectOptions(screen.getByLabelText('Causa'), 'compromiso')
    expect(screen.getByText(/quedan en espera hasta que el equipo use la clave nueva/)).toBeInTheDocument()
    await user.click(enviar)
    expect(rotarCredencial).toHaveBeenCalledWith('FARM-01-CDL', 'Rotación periódica', 'compromiso')
    expect(await screen.findByTestId('token-rotado')).toHaveTextContent('token-visible-una-vez')
    await user.click(screen.getByRole('button', { name: 'Listo, ya la guardé' }))
    expect(screen.queryByText('token-visible-una-vez')).toBeNull()
  })

  it('rotar está deshabilitado en un equipo dado de baja', () => {
    montar([dispositivo({ activo: false })], {}, '/dispositivos/FARM-01-CDL?tab=seguridad')
    expect(screen.getByRole('button', { name: 'Cambiar clave' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Dar de baja…' })).toBeNull()
  })

  it('revoca con motivo obligatorio desde la zona de riesgo', async () => {
    const revocarCredencial = vi.fn().mockResolvedValue({
      device_id: 'FARM-01-CDL', revocada_en: '2026-11-29T10:00:00Z', credencial_broker_retirada: true,
      sesion_broker_cerrada: true, broker_pendiente: null, broker_pendiente_motivo: null, mensaje_broker: null,
    })
    montar([dispositivo({ mqtt_token_activo: true })], { revocarCredencial }, '/dispositivos/FARM-01-CDL?tab=seguridad')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Anular clave…' }))
    const dialogo = screen.getByRole('alertdialog')
    const confirmar = within(dialogo).getByRole('button', { name: 'Anular clave' })
    expect(confirmar).toBeDisabled()
    await user.type(within(dialogo).getByLabelText('Motivo'), 'Equipo extraviado')
    await user.click(confirmar)
    expect(revocarCredencial).toHaveBeenCalledWith('FARM-01-CDL', 'Equipo extraviado')
    expect(await screen.findByText(/Clave anulada\. El sistema ya no acepta/)).toBeInTheDocument()
  })

  it('HU-44 esc. 3: si el broker no expulsó la sesión, avisa en lugar de informar éxito', async () => {
    const revocarCredencial = vi.fn().mockResolvedValue({
      device_id: 'FARM-01-CDL', revocada_en: '2026-11-29T10:00:00Z', credencial_broker_retirada: true,
      sesion_broker_cerrada: false, broker_pendiente: 'expulsar_sesion', broker_pendiente_motivo: 'api_broker_error',
      mensaje_broker: 'La API del broker no expulsó la sesión abierta del nodo.',
    })
    montar([dispositivo({ mqtt_token_activo: true })], { revocarCredencial }, '/dispositivos/FARM-01-CDL?tab=seguridad')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Anular clave…' }))
    const dialogo = screen.getByRole('alertdialog')
    await user.type(within(dialogo).getByLabelText('Motivo'), 'Equipo extraviado')
    await user.click(within(dialogo).getByRole('button', { name: 'Anular clave' }))

    expect(await screen.findByText('La API del broker no expulsó la sesión abierta del nodo.')).toBeInTheDocument()
    expect(screen.getByText(/falta retirarla en la consola/i)).toBeInTheDocument()
    expect(screen.queryByText(/Clave anulada\. El sistema ya no acepta/)).not.toBeInTheDocument()
  })

  it('HU-44 esc. 3: con el broker manual (credencial no retirada) también avisa', async () => {
    const revocarCredencial = vi.fn().mockResolvedValue({
      device_id: 'FARM-01-CDL', revocada_en: '2026-11-29T10:00:00Z', credencial_broker_retirada: null,
      sesion_broker_cerrada: null, broker_pendiente: 'retirar', broker_pendiente_motivo: 'modo_manual', mensaje_broker: null,
    })
    montar([dispositivo({ mqtt_token_activo: true })], { revocarCredencial }, '/dispositivos/FARM-01-CDL?tab=seguridad')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Anular clave…' }))
    const dialogo = screen.getByRole('alertdialog')
    await user.type(within(dialogo).getByLabelText('Motivo'), 'Equipo extraviado')
    await user.click(within(dialogo).getByRole('button', { name: 'Anular clave' }))

    expect(await screen.findByText(/falta retirarla en la consola/i)).toBeInTheDocument()
    expect(screen.queryByText(/Clave anulada\. El sistema ya no acepta/)).not.toBeInTheDocument()
  })

  it('una credencial revocada en el backend no ofrece revocar de nuevo', () => {
    montar(
      [dispositivo({ mqtt_token_activo: false, mqtt_credencial_actualizada_en: '2026-10-20T10:00:00Z' })],
      {},
      '/dispositivos/FARM-01-CDL?tab=seguridad',
    )
    expect(screen.queryByRole('button', { name: 'Anular clave…' })).toBeNull()
  })

  it('HU-44 esc. 3: una baja con el broker incompleto no se anuncia como éxito silencioso', async () => {
    const darDeBaja = vi.fn().mockResolvedValue({
      estado: 'ok',
      broker: { resultado_broker: 'error', sesion_broker_cerrada: false, broker_pendiente: 'expulsar_sesion',
        mensaje_broker: 'La API del broker no expulsó la sesión abierta del nodo.' },
    })
    montar([dispositivo()], { darDeBaja }, '/dispositivos/FARM-01-CDL?tab=seguridad')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Dar de baja…' }))
    const dialogo = screen.getByRole('alertdialog')
    await user.click(within(dialogo).getByRole('button', { name: 'Confirmar' }))
    const aviso = await within(dialogo).findByRole('alert')
    expect(aviso).toHaveTextContent(/falta retirar su acceso en la consola/i)
    expect(aviso).toHaveTextContent('La API del broker no expulsó la sesión abierta del nodo.')
    expect(within(dialogo).queryByText('Equipo dado de baja.')).not.toBeInTheDocument()
  })

  it('HU-43: dar de baja pide motivo y anuncia que el histórico se conserva', async () => {
    const darDeBaja = vi.fn().mockResolvedValue({ estado: 'ok', broker: { resultado_broker: 'sincronizado' } })
    montar([dispositivo()], { darDeBaja }, '/dispositivos/FARM-01-CDL?tab=seguridad')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Dar de baja…' }))
    const dialogo = screen.getByRole('alertdialog')
    expect(dialogo).toHaveTextContent(/lecturas pasadas se conservan/)
    await user.selectOptions(within(dialogo).getByLabelText('Motivo de baja'), 'reemplazo')
    await user.click(within(dialogo).getByRole('button', { name: 'Confirmar' }))
    expect(darDeBaja).toHaveBeenCalledWith('FARM-01-CDL', 'reemplazo', '', '')
    expect(await within(dialogo).findByRole('status')).toHaveTextContent('Equipo dado de baja.')
  })

  it('HU-44: con la consola confirmada la retención sigue hasta la prueba de posesión', async () => {
    const reenviarDesafio = vi.fn().mockResolvedValue('ok')
    montar(
      [dispositivo({ mqtt_token_activo: true, broker_pendiente: null, rotacion_por_compromiso: true, posesion_pendiente: true })],
      { reenviarDesafio },
      '/dispositivos/FARM-01-CDL?tab=seguridad',
    )
    expect(screen.getAllByText('Lecturas en espera').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Esperando que el equipo use la clave nueva').length).toBeGreaterThan(0)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Volver a verificar' }))
    expect(reenviarDesafio).toHaveBeenCalledWith('FARM-01-CDL')
  })
})

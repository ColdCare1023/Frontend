/**
 * HU-41 esc. 2: «tanto frontend como FastAPI permiten la operación conforme al
 * rol vigente», ahora para las ACCIONES DE ESCRITURA (la prueba de rutas está
 * en matrizRolesFrontendBackend.test.ts).
 *
 * - Se leen del código fuente TODAS las llamadas de escritura
 *   (`post/patch/put/delete`) del frontend y cada una debe estar clasificada:
 *   la acción (botón) que la ofrece, la pantalla que la contiene o el acceso
 *   público/autenticado del backend. Una llamada nueva sin clasificar falla.
 * - Para cada acción, el rol ve el botón si y solo si el backend
 *   (matrizRbacBackend.json, copia de MATRIZ_ESPERADA) le permite el endpoint.
 * - Para cada pantalla, todo rol que la abre tiene permiso en el backend para
 *   las escrituras que ofrece.
 * - AlertasPage se renderiza con cada rol: los botones «Reconocer» y
 *   «Registrar acción correctiva» siguen la misma regla.
 */
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useAuthStore } from '@/application/stores/authStore'
import type { AccionCorrectiva, AlertaTermica } from '@/domain/entities/AlertaTermica'
import { ROLES, type Rol } from '@/domain/value-objects/Rol'
import { puedeAbrirRuta } from '@/presentation/navegacion'
import { puedeRectificarAccion } from '@/presentation/pages/alertas/tipos'
import { ACCIONES_ESCRITURA, puedeAccion, type AccionEscritura } from '@/presentation/permisosAcciones'
import fixture from './matrizRbacBackend.json'

const useAlertas = vi.hoisted(() => vi.fn())
vi.mock('@/application/hooks/useAlertas', () => ({ useAlertas }))
vi.mock('@/application/hooks/useIncidentesOperativos', () => ({
  useIncidentesOperativos: () => ({ incidentes: [], cargando: false, errorCarga: false, consultar: vi.fn() }),
}))
vi.mock('@/application/hooks/useAtendidasRecientes', () => ({
  useAtendidasRecientes: () => ({ alertas: [], estado: 'listo', limite: 50, recargar: vi.fn() }),
}))

import { AlertasPage } from '@/presentation/pages/AlertasPage'

type RolesBackend = string[] | 'PUBLICO' | 'AUTENTICADO'

/** `{alerta_id}`, `${alertaId}` → `{}`: misma forma para comparar rutas. */
const normalizar = (ruta: string) => ruta.replace(/\$\{[^}]+\}|\{[^}]+\}/g, '{}')

const MATRIZ = new Map<string, RolesBackend>(
  fixture.matriz.map((e) => [`${e.metodo} ${normalizar(e.ruta)}`, e.roles as RolesBackend]),
)

function backendPermite(rol: Rol, endpoint: string): boolean {
  const roles = MATRIZ.get(normalizar(endpoint))
  if (roles === undefined) throw new Error(`${endpoint} no está en la matriz del backend (¿cambió? regenerar el fixture)`)
  if (roles === 'PUBLICO' || roles === 'AUTENTICADO') return true
  return rol === 'administrador' || roles.includes(rol)
}

// --- Llamadas de escritura del frontend, leídas del código fuente ---------

const FUENTES = import.meta.glob(['/src/**/*.ts', '/src/**/*.tsx', '!/src/tests/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

const LLAMADA = /\.(post|patch|put|delete)(?:<[^>(]*>)?\(\s*(?:rutaApi)?([`'])(\/api\/[^`']+)\2/g

/**
 * Rutas con un segmento variable de acción (`${accion}`): se expanden a los
 * valores que admite su tipo en el hook (useUsuarios.asignarTemporal).
 */
const DINAMICAS: Record<string, string[]> = {
  'POST /api/usuarios/{}/{}': ['POST /api/usuarios/{}/reactivar', 'POST /api/usuarios/{}/restablecer-password'],
}

function escriturasDelFrontend(): Map<string, string[]> {
  const halladas = new Map<string, string[]>()
  for (const [archivo, fuente] of Object.entries(FUENTES)) {
    if (!fuente.includes('apiClient')) continue
    for (const [, metodo, , ruta] of fuente.matchAll(LLAMADA)) {
      const endpoint = `${metodo.toUpperCase()} ${normalizar(ruta)}`
      for (const concreto of DINAMICAS[endpoint] ?? [endpoint]) {
        halladas.set(concreto, [...(halladas.get(concreto) ?? []), archivo])
      }
    }
  }
  return halladas
}

/**
 * Cómo limita el frontend cada escritura:
 * - `accion`: un botón que se muestra con `puedeAccion` (permisosAcciones.ts).
 * - `rectificar`: `puedeRectificarAccion` (QF o técnico autor de la acción).
 * - `pantalla`: solo existe dentro de una pantalla cuyo acceso ya limita el rol.
 * - `sesion`: login, privacidad, contraseñas (PUBLICO o AUTENTICADO en el backend).
 * - `demo`: simulador del modo demo, fuera de la API real (no está en la matriz).
 */
type Clasificacion =
  | { tipo: 'accion'; accion: AccionEscritura }
  | { tipo: 'rectificar' }
  | { tipo: 'pantalla'; ruta: string }
  | { tipo: 'sesion' }
  | { tipo: 'demo' }

const CLASIFICACION: Record<string, Clasificacion> = {
  'PATCH /api/alertas/{}/revisar': { tipo: 'accion', accion: 'reconocerAlerta' },
  'POST /api/alertas/{}/acciones-correctivas': { tipo: 'accion', accion: 'registrarAccionCorrectiva' },
  'POST /api/alertas/acciones-correctivas/{}/rectificar': { tipo: 'rectificar' },
  'PATCH /api/dispositivos/{}/calibracion': { tipo: 'accion', accion: 'registrarCalibracion' },
  'POST /api/ia/modelo/versiones': { tipo: 'accion', accion: 'gestionarModeloIA' },
  'POST /api/ia/modelo/versiones/{}/activar': { tipo: 'accion', accion: 'gestionarModeloIA' },
  'POST /api/ia/modelo/versiones/{}/desactivar': { tipo: 'accion', accion: 'gestionarModeloIA' },
  'POST /api/trazabilidad/corrupcion/{}/aislar': { tipo: 'accion', accion: 'aislarCorrupcion' },
  'POST /api/dispositivos': { tipo: 'pantalla', ruta: '/dispositivos' },
  'POST /api/dispositivos/{}/baja': { tipo: 'pantalla', ruta: '/dispositivos' },
  'PATCH /api/dispositivos/{}/instalacion': { tipo: 'pantalla', ruta: '/dispositivos' },
  'PATCH /api/dispositivos/{}/responsable': { tipo: 'pantalla', ruta: '/dispositivos' },
  'POST /api/dispositivos/{}/broker/confirmar': { tipo: 'pantalla', ruta: '/dispositivos' },
  'POST /api/dispositivos/{}/credenciales/reenviar-desafio': { tipo: 'pantalla', ruta: '/dispositivos' },
  'POST /api/dispositivos/{}/credenciales/rotar': { tipo: 'pantalla', ruta: '/dispositivos' },
  'POST /api/dispositivos/{}/credenciales/revocar': { tipo: 'pantalla', ruta: '/dispositivos' },
  'POST /api/usuarios': { tipo: 'pantalla', ruta: '/usuarios' },
  'PATCH /api/usuarios/{}/desactivar': { tipo: 'pantalla', ruta: '/usuarios' },
  'PATCH /api/usuarios/{}/rol': { tipo: 'pantalla', ruta: '/usuarios' },
  'POST /api/usuarios/{}/reactivar': { tipo: 'pantalla', ruta: '/usuarios' },
  'POST /api/usuarios/{}/restablecer-password': { tipo: 'pantalla', ruta: '/usuarios' },
  'POST /api/demo/dispositivos/{}/simulacion': { tipo: 'demo' },
  'POST /api/demo/trazabilidad/simular-inconsistencia': { tipo: 'demo' },
}

const ESCRITURAS = escriturasDelFrontend()

describe('HU-41 esc. 2: acciones de escritura del frontend frente a la matriz del backend', () => {
  it('se encuentran las escrituras del código (la lectura del fuente no pasa en vacío)', () => {
    expect(ESCRITURAS.size).toBeGreaterThanOrEqual(25)
    expect(ESCRITURAS.has('PATCH /api/alertas/{}/revisar')).toBe(true)
  })

  it('toda escritura del frontend está clasificada y existe en la matriz del backend', () => {
    const sinClasificar = [...ESCRITURAS.keys()].filter((endpoint) => {
      if (CLASIFICACION[endpoint]) return false
      // Sesión: el backend la declara pública o para cualquier autenticado.
      const roles = MATRIZ.get(endpoint)
      return !(roles === 'PUBLICO' || roles === 'AUTENTICADO')
    })
    expect(sinClasificar, 'escrituras sin clasificar (añadirlas a CLASIFICACION)').toEqual([])
    for (const [endpoint, clase] of Object.entries(CLASIFICACION)) {
      if (clase.tipo === 'demo') expect(MATRIZ.has(endpoint), endpoint).toBe(false)
      else expect(MATRIZ.has(endpoint), `${endpoint} en la matriz`).toBe(true)
    }
  })

  const accionesConEndpoint = Object.entries(CLASIFICACION).flatMap(([endpoint, clase]) =>
    clase.tipo === 'accion' ? ROLES.map((rol) => [clase.accion, endpoint, rol] as const) : [],
  )

  it.each(accionesConEndpoint)('acción %s (%s) con rol %s: el botón se ofrece si y solo si el backend lo permite', (accion, endpoint, rol) => {
    expect({ accion, rol, frontend: puedeAccion(rol, accion) }).toEqual({ accion, rol, frontend: backendPermite(rol, endpoint) })
  })

  it('todas las acciones de permisosAcciones.ts tienen un endpoint contrastado', () => {
    const contrastadas = new Set(Object.values(CLASIFICACION).flatMap((c) => (c.tipo === 'accion' ? [c.accion] : [])))
    expect([...contrastadas].sort()).toEqual(Object.keys(ACCIONES_ESCRITURA).sort())
  })

  it.each(ROLES)('rectificar con rol %s: el autor la ve si y solo si el backend se lo permite', (rol) => {
    const propia = { usuario_id: 'u-1', vigente: true } as AccionCorrectiva
    expect(puedeRectificarAccion({ id: 'u-1', rol }, propia)).toBe(
      backendPermite(rol, 'POST /api/alertas/acciones-correctivas/{accion_id}/rectificar'),
    )
  })

  const pantallas = Object.entries(CLASIFICACION).flatMap(([endpoint, clase]) =>
    clase.tipo === 'pantalla' ? ROLES.map((rol) => [clase.ruta, endpoint, rol] as const) : [],
  )

  it.each(pantallas)('pantalla %s (%s) con rol %s: quien la abre tiene permiso en el backend', (ruta, endpoint, rol) => {
    if (puedeAbrirRuta(rol, ruta)) expect(backendPermite(rol, endpoint), `${rol} abre ${ruta}`).toBe(true)
  })
})

// --- Renderizado: los botones de AlertasPage siguen la regla ----------------

const PENDIENTE: AlertaTermica = {
  id: 'al-1',
  reading_id: 'l-1',
  device_id: 'FARM-01-CDL',
  nivel_riesgo: 'excursion_critica',
  mensaje: 'Temperatura fuera del rango 2-8 °C',
  revisada: false,
  created_at: '2026-07-25T12:00:00Z',
  estado: 'pendiente',
} as AlertaTermica

function sesionCon(rol: Rol) {
  useAuthStore.setState({
    usuario: { id: 'u-1', email: `${rol}@upc.pe`, rol, expiraEn: Date.now() + 3600_000 },
    autenticado: true,
  })
}

describe('HU-41 esc. 2: AlertasPage muestra las acciones de escritura según la matriz del backend', () => {
  beforeEach(() => {
    useAlertas.mockReset()
    useAlertas.mockReturnValue({
      alertas: [PENDIENTE],
      cargando: false,
      errorCarga: false,
      filtro: 'pendiente',
      setFiltro: vi.fn(),
      reintentar: vi.fn(),
      reconocerAlerta: vi.fn().mockResolvedValue('ok'),
      registrarAccionCorrectiva: vi.fn().mockResolvedValue('ok'),
      obtenerCicloAtencion: vi.fn().mockResolvedValue([]),
      rectificarAccion: vi.fn().mockResolvedValue('ok'),
    })
  })

  it.each(ROLES)('rol %s', async (rol) => {
    sesionCon(rol)
    render(<MemoryRouter><AlertasPage /></MemoryRouter>)

    const reconocer = screen.queryByRole('button', { name: /reconocer alerta de FARM-01-CDL/i }) !== null
    const registrar = screen.queryByRole('button', { name: /registrar acción correctiva/i }) !== null
    expect({ rol, reconocer, registrar }).toEqual({
      rol,
      reconocer: backendPermite(rol, 'PATCH /api/alertas/{alerta_id}/revisar'),
      registrar: backendPermite(rol, 'POST /api/alertas/{alerta_id}/acciones-correctivas'),
    })
    // Sin botón, la pestaña «Acción correctiva» del detalle tampoco aparece.
    if (!registrar) {
      await userEvent.setup().click(screen.getByRole('button', { name: /cronología de atención/i }))
      expect(within(await screen.findByRole('dialog')).queryByRole('tab', { name: 'Acción correctiva' })).not.toBeInTheDocument()
    }
  })
})

/**
 * HU-41 esc. 2: «tanto frontend como FastAPI permiten la operación conforme al
 * rol vigente». Contrasta el mapa de rutas y roles del frontend con la matriz
 * de permisos del backend:
 *
 * - App.tsx (guardas `RequireRoles`) se lee como texto y se compara con
 *   `SECCIONES` de navegacion.ts: el riel y las rutas deben decir lo mismo.
 * - Cada pantalla se asocia a los endpoints que necesita para mostrar sus
 *   datos; para cada rol, la pantalla se abre si y solo si el backend le
 *   permite esos endpoints (matrizRbacBackend.json, copia de MATRIZ_ESPERADA
 *   del backend; el administrador pasa todo, como en rbac.verificar_permiso).
 */
import { describe, expect, it } from 'vitest'

import appFuente from '@/App.tsx?raw'
import { ROLES, tienePermiso, type Rol } from '@/domain/value-objects/Rol'
import { SECCIONES, puedeAbrirRuta } from '@/presentation/navegacion'
import fixture from './matrizRbacBackend.json'

type RolesBackend = string[] | 'PUBLICO' | 'AUTENTICADO'

const MATRIZ = new Map<string, RolesBackend>(
  fixture.matriz.map((e) => [`${e.metodo} ${e.ruta}`, e.roles as RolesBackend]),
)

/** El backend permite `endpoint` al rol (administrador implícito). */
function backendPermite(rol: Rol, endpoint: string): boolean {
  const roles = MATRIZ.get(endpoint)
  if (roles === undefined) throw new Error(`${endpoint} no está en la matriz del backend (¿cambió? regenerar el fixture)`)
  if (roles === 'PUBLICO' || roles === 'AUTENTICADO') return true
  return rol === 'administrador' || roles.includes(rol)
}

/**
 * Endpoints de lectura sin los que la pantalla no muestra su contenido
 * principal (los hooks de cada página). `null`: la pantalla no depende de un
 * endpoint de la matriz (guía estática; /health/detalle vive fuera de /api y
 * no figura en MATRIZ_ESPERADA, ver la prueba específica más abajo).
 */
const ENDPOINTS_DE_PANTALLA: Record<string, string[] | null> = {
  '/dashboard': ['GET /api/dispositivos/estado-operativo', 'GET /api/lecturas', 'GET /api/alertas'],
  '/alertas': ['GET /api/alertas', 'GET /api/alertas/{alerta_id}/acciones-correctivas'],
  '/historial': ['GET /api/lecturas', 'GET /api/lecturas/serie'],
  '/guia': null,
  '/trazabilidad': ['GET /api/trazabilidad', 'GET /api/trazabilidad/cadenas', 'GET /api/trazabilidad/verificar'],
  '/reportes': ['GET /api/reportes/bpa'],
  '/metricas-ia': ['GET /api/ia/modelo'],
  '/configuracion-equipos': ['GET /api/dispositivos/{device_id}/historial-configuracion', 'GET /api/dispositivos/estado-operativo', 'GET /api/trazabilidad/cadenas'],
  '/auditoria': ['GET /api/auditoria'],
  '/usuarios': ['GET /api/usuarios'],
  '/dispositivos': ['GET /api/dispositivos'],
  '/estado-servicio': null,
}

/**
 * Lee de App.tsx las rutas protegidas y los roles de la guarda `RequireRoles`
 * que las envuelve (`null`: cualquier usuario autenticado del layout). Se
 * apoya en el formato del archivo (una `<Route` por línea); si cambia y no se
 * encuentran las rutas, la prueba falla en lugar de pasar en vacío.
 */
function rutasDeApp(fuente: string): Map<string, Rol[] | null> {
  const rutas = new Map<string, Rol[] | null>()
  const pila: (Rol[] | null)[] = []
  for (const linea of fuente.split('\n')) {
    const guarda = /<Route element=\{<RequireRoles roles=\{\[([^\]]*)\]\} \/>\}>/.exec(linea)
    if (guarda) {
      pila.push(guarda[1].split(',').map((r) => r.trim().replace(/'/g, '')).filter(Boolean) as Rol[])
      continue
    }
    const ruta = /<Route path="(\/[^"]+)"/.exec(linea)
    if (ruta) {
      rutas.set(ruta[1], pila.at(-1) ?? null)
      if (!linea.trimEnd().endsWith('/>')) pila.push(pila.at(-1) ?? null)
      continue
    }
    if (/<Route\b/.test(linea) && !linea.trimEnd().endsWith('/>')) pila.push(pila.at(-1) ?? null)
    if (linea.includes('</Route>')) pila.pop()
  }
  return rutas
}

const RUTAS_APP = rutasDeApp(appFuente)
const ITEMS = SECCIONES.flatMap((s) => s.items)

describe('HU-41 esc. 2: rutas y roles del frontend frente a la matriz del backend', () => {
  it('el fixture conserva su origen y la matriz completa', () => {
    expect(fixture._origen).toMatch(/test_hu41_rbac_matriz\.py/)
    expect(MATRIZ.size).toBeGreaterThanOrEqual(70)
  })

  it('App.tsx declara todas las pantallas del riel, con las mismas restricciones que navegacion.ts', () => {
    for (const item of ITEMS) {
      expect(RUTAS_APP.has(item.ruta), `${item.ruta} en App.tsx`).toBe(true)
      const guarda = RUTAS_APP.get(item.ruta)
      if (guarda === null) {
        // Sin RequireRoles: abierta a los cuatro roles; el riel debe decir lo mismo.
        expect(ROLES.every((rol) => tienePermiso(rol, item.roles)), `${item.ruta}: riel abierto a todos`).toBe(true)
      } else {
        expect([...(guarda ?? [])].sort(), item.ruta).toEqual([...item.roles].sort())
      }
    }
  })

  it('cada pantalla del riel tiene asociados sus endpoints (no queda ninguna sin contrastar)', () => {
    expect(Object.keys(ENDPOINTS_DE_PANTALLA).sort()).toEqual(ITEMS.map((i) => i.ruta).sort())
  })

  const casos = ITEMS.flatMap((item) => ROLES.map((rol) => [item.ruta, rol] as const))

  it.each(casos)('%s con rol %s: el frontend la abre si y solo si el backend sirve sus datos', (ruta, rol) => {
    const endpoints = ENDPOINTS_DE_PANTALLA[ruta]
    if (endpoints === null) return
    const frontend = puedeAbrirRuta(rol, ruta)
    const backend = endpoints.every((endpoint) => backendPermite(rol, endpoint))
    expect({ ruta, rol, frontend }).toEqual({ ruta, rol, frontend: backend })
  })

  it('las pantallas sin endpoint en la matriz quedan como en el backend: guía para todos; estado del servicio solo administrador', () => {
    for (const rol of ROLES) expect(puedeAbrirRuta(rol, '/guia')).toBe(true)
    // GET /health/detalle es require_roles(ADMINISTRADOR) (fuera de MATRIZ_ESPERADA).
    expect(ROLES.filter((rol) => puedeAbrirRuta(rol, '/estado-servicio'))).toEqual(['administrador'])
  })

  it('acciones de escritura clave: el backend reserva al QF el reconocimiento y la acción correctiva, y al administrador la gestión', () => {
    // Las pantallas ofrecen estos botones con la misma regla (AlertasPage,
    // Usuarios, Dispositivos): aquí se fija la referencia del backend.
    expect(ROLES.filter((rol) => backendPermite(rol, 'PATCH /api/alertas/{alerta_id}/revisar'))).toEqual(['administrador', 'farmaceutico'])
    expect(ROLES.filter((rol) => backendPermite(rol, 'POST /api/usuarios'))).toEqual(['administrador'])
    expect(ROLES.filter((rol) => backendPermite(rol, 'PATCH /api/dispositivos/{device_id}/instalacion'))).toEqual(['administrador'])
  })
})

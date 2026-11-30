import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import type { AxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { App } from '@/App'
import { useAuthStore } from '@/application/stores/authStore'
import { apiClient, getAccessToken, setAccessToken } from '@/infrastructure/api/apiClient'
import { REINTENTO_MAX_MS, suscribirseTiempoReal } from '@/infrastructure/sse/sseClient'
import { RequireAuth } from '@/presentation/components/RouteGuards'
import { LoginPage } from '@/presentation/pages/LoginPage'
import openapi from '../contrato/openapi-backend.json'
import { esperarAviso, esperarMicrotasks, instalarAdaptadorFalso, tokenDe } from '../ayudas'

/**
 * HU-40 esc. 4: casos de gestión de sesión del plan de seguridad
 * (docs/seguridad/casos-sesion-HU-40.md). Cada `it` es un caso CS-0n del plan.
 *
 * Alcance: estos casos verifican la estrategia de sesión (dónde vive el JWT,
 * cuándo se descarta y si se reutiliza). Su resultado se informa como
 * verificación de esa estrategia, NO como inmunidad frente a XSS: un script
 * inyectado en la página podría usar el token en memoria mientras la pestaña
 * siga abierta.
 */

const TOKEN = tokenDe('farmaceutico', 'farmaceutico@upc.pe')
/** Token que emite el backend al cambiar la contraseña (invalida el anterior). */
const TOKEN_TRAS_CAMBIO = tokenDe('farmaceutico', 'farmaceutico+nuevo@upc.pe')
const TICKET_SSE = 'ticket-sse-efimero'

/** Respuestas del backend para los flujos que abren sesión. */
function backend(config: AxiosRequestConfig) {
  switch (config.url) {
    case '/api/auth/login':
      return String(config.data).includes('codigo%40upc.pe')
        ? { data: { access_token: null, token_type: 'bearer', requiere_codigo: true, desafio: 'desafio-1' } }
        : { data: { access_token: TOKEN, token_type: 'bearer' } }
    case '/api/auth/login/verificar':
    case '/api/auth/google':
      return { data: { access_token: TOKEN, token_type: 'bearer' } }
    case '/api/auth/cambiar-password':
      return { data: { access_token: TOKEN_TRAS_CAMBIO, token_type: 'bearer' } }
    case '/api/auth/sse-ticket':
      return { data: { ticket: TICKET_SSE } }
    default:
      return { data: {} }
  }
}

/**
 * Todo lo que el navegador conserva al alcance de JavaScript fuera de la
 * memoria de la SPA: Web Storage, cookies legibles, la URL y el estado del
 * historial (que el navegador guarda entre recargas).
 */
function volcadoNavegador(): string {
  const entradas = (almacen: Storage) =>
    Array.from({ length: almacen.length }, (_, i) => {
      const clave = almacen.key(i) ?? ''
      return `${clave}=${almacen.getItem(clave) ?? ''}`
    })
  return [
    ...entradas(localStorage),
    ...entradas(sessionStorage),
    document.cookie,
    window.location.href,
    JSON.stringify(window.history.state),
  ].join('\n')
}

/** EventSource falso: guarda la URL y permite emitir eventos con nombre. */
class EventSourceFalso {
  static instancias: EventSourceFalso[] = []
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  private oyentes = new Map<string, Array<(evento: MessageEvent) => void>>()
  constructor(public url: string) {
    EventSourceFalso.instancias.push(this)
  }
  addEventListener(tipo: string, oyente: (evento: MessageEvent) => void) {
    this.oyentes.set(tipo, [...(this.oyentes.get(tipo) ?? []), oyente])
  }
  emitir(tipo: string) {
    this.oyentes.get(tipo)?.forEach((oyente) => oyente(new MessageEvent(tipo, { data: '{}' })))
  }
  close() {}
}

describe('HU-40 esc. 4: casos de sesión del plan de seguridad (verificación de la estrategia de sesión, no inmunidad frente a XSS)', () => {
  let adaptador: ReturnType<typeof instalarAdaptadorFalso>
  const abrirIndexedDb = vi.fn()

  beforeEach(() => {
    setAccessToken(null)
    useAuthStore.setState(useAuthStore.getInitialState(), true)
    EventSourceFalso.instancias = []
    // jsdom no trae IndexedDB: un doble permite afirmar que nadie lo abre.
    vi.stubGlobal('indexedDB', { open: abrirIndexedDb, deleteDatabase: vi.fn() })
    adaptador = instalarAdaptadorFalso(backend)
  })

  afterEach(() => {
    adaptador.restaurar()
    setAccessToken(null)
    vi.unstubAllGlobals()
    vi.useRealTimers()
    window.history.replaceState(null, '', '/')
  })

  describe('CS-01 (HU-40 esc. 1): el JWT no sale de la memoria de la SPA', () => {
    const flujos: Array<[string, () => Promise<unknown>]> = [
      ['contraseña', () => useAuthStore.getState().login('farmaceutico@upc.pe', 'Secreta-2026')],
      [
        'contraseña y código por correo',
        async () => {
          const desafio = await useAuthStore.getState().login('codigo@upc.pe', 'Secreta-2026')
          await useAuthStore.getState().verificarCodigo(desafio!.desafio, '123456')
        },
      ],
      ['Google', () => useAuthStore.getState().loginConGoogle('id-token-de-google')],
    ]

    it.each(flujos)('tras el login con %s no está en Web Storage, cookies, IndexedDB ni la URL', async (_, entrar) => {
      await entrar()

      expect(getAccessToken()).toBe(TOKEN)
      const volcado = volcadoNavegador()
      expect(volcado).not.toContain(TOKEN)
      // Mismo criterio que la inspección manual: ningún valor con forma de JWT.
      expect(volcado).not.toMatch(/eyJ/)
      expect(abrirIndexedDb).not.toHaveBeenCalled()
      // sessionStorage solo guarda la marca para el aviso del login.
      expect(Object.keys(sessionStorage)).toEqual(['cf_sesion_previa'])
    })

    it('tras cambiar la contraseña, ni el token nuevo ni el anterior quedan persistidos', async () => {
      await useAuthStore.getState().login('farmaceutico@upc.pe', 'Secreta-2026')

      await useAuthStore.getState().cambiarPassword('Secreta-2026', 'Nueva-Secreta-2026')

      expect(getAccessToken()).toBe(TOKEN_TRAS_CAMBIO)
      const volcado = volcadoNavegador()
      expect(volcado).not.toContain(TOKEN)
      expect(volcado).not.toContain(TOKEN_TRAS_CAMBIO)
      expect(abrirIndexedDb).not.toHaveBeenCalled()
    })
  })

  describe('CS-02 (HU-40 esc. 2): perder la memoria de la aplicación exige autenticarse de nuevo', () => {
    it('una carga nueva de los módulos (recarga) no recupera la sesión aunque sessionStorage sobreviva', async () => {
      await useAuthStore.getState().login('farmaceutico@upc.pe', 'Secreta-2026')
      expect(sessionStorage.getItem('cf_sesion_previa')).toBe('1')

      // Recargar la página vuelve a evaluar los módulos: lo que vive en memoria
      // desaparece y solo queda lo que el navegador conserva.
      vi.resetModules()
      const apiRecargada = await import('@/infrastructure/api/apiClient')
      const { useAuthStore: storeRecargado } = await import('@/application/stores/authStore')

      expect(apiRecargada.getAccessToken()).toBeNull()
      expect(storeRecargado.getState()).toMatchObject({ autenticado: false, usuario: null })
    })

    it('no hay renovación silenciosa: el contrato del backend no expone refresh token', () => {
      // Sin refresh, la única forma de volver a tener sesión es el login. Si el
      // backend añade uno, este caso obliga a revisar el plan (dónde viviría).
      const rutasRenovacion = Object.keys(openapi.paths).filter((ruta) => /refresh|renov/i.test(ruta))

      expect(rutasRenovacion).toEqual([])
    })

    it('la ruta protegida lleva al login y explica que la recarga cerró la sesión', async () => {
      await useAuthStore.getState().login('farmaceutico@upc.pe', 'Secreta-2026')
      // Estado tras la recarga: memoria vacía, marca de sesión previa intacta.
      setAccessToken(null)
      useAuthStore.setState(useAuthStore.getInitialState(), true)

      render(
        <MemoryRouter initialEntries={['/dashboard']}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route element={<RequireAuth />}>
              <Route path="/dashboard" element={<p>panel protegido</p>} />
            </Route>
          </Routes>
        </MemoryRouter>,
      )

      expect(screen.getByRole('heading', { name: 'Iniciar sesión' })).toBeInTheDocument()
      expect(screen.queryByText('panel protegido')).not.toBeInTheDocument()
      await esperarAviso('status', 'la sesión se cierra al recargar la página')
    })
  })

  describe('CS-03 (HU-40 esc. 3): el logout elimina el token y nada lo reutiliza', () => {
    it('solo la revocación lleva el token; las llamadas protegidas posteriores salen sin Authorization', async () => {
      await useAuthStore.getState().login('farmaceutico@upc.pe', 'Secreta-2026')
      await apiClient.get('/api/dispositivos')

      useAuthStore.getState().logout()
      await esperarMicrotasks()
      const desdeLogout = adaptador.peticiones.length
      await apiClient.get('/api/lecturas')
      await apiClient.get('/api/alertas')

      expect(getAccessToken()).toBeNull()
      const posteriores = adaptador.peticiones.slice(desdeLogout)
      expect(posteriores.map((p) => p.url)).toEqual(['/api/lecturas', '/api/alertas'])
      for (const peticion of posteriores) expect(peticion.headers.Authorization).toBeUndefined()
      const conToken = adaptador.peticiones
        .filter((p) => String(p.headers.Authorization ?? '').includes(TOKEN))
        .map((p) => p.url)
      expect(conToken).toEqual(['/api/dispositivos', '/api/auth/logout'])
      expect(volcadoNavegador()).not.toContain(TOKEN)
      expect(sessionStorage.getItem('cf_sesion_previa')).toBeNull()
    })
  })

  describe('CS-03b (HU-40 esc. 3): una operación en vuelo no reabre la sesión cerrada', () => {
    /** Retiene la respuesta de `url` hasta llamar a `liberar()`; el resto pasa directo. */
    function retenerRespuesta(url: string) {
      const delegado = apiClient.defaults.adapter as (config: AxiosRequestConfig) => Promise<unknown>
      let liberar!: () => void
      const enVuelo = new Promise<void>((resolver) => (liberar = resolver))
      apiClient.defaults.adapter = (async (config: AxiosRequestConfig) => {
        if (config.url === url) await enVuelo
        return delegado(config)
      }) as typeof apiClient.defaults.adapter
      return () => liberar()
    }

    it('el token que emite un cambio de contraseña pendiente al cerrar sesión no se instala y se revoca', async () => {
      await useAuthStore.getState().login('farmaceutico@upc.pe', 'Secreta-2026')
      const liberar = retenerRespuesta('/api/auth/cambiar-password')

      const cambio = useAuthStore.getState().cambiarPassword('Secreta-2026', 'Nueva-Secreta-2026')
      useAuthStore.getState().logout()
      expect(getAccessToken()).toBeNull()
      liberar()
      await cambio.catch(() => {})
      await esperarMicrotasks()

      expect(useAuthStore.getState().autenticado).toBe(false)
      expect(useAuthStore.getState().usuario).toBeNull()
      expect(getAccessToken()).toBeNull()
      expect(sessionStorage.getItem('cf_sesion_previa')).toBeNull()
      // El backend ya emitió el token nuevo: se pide su revocación con él mismo.
      const revocaciones = adaptador.peticiones.filter((p) => p.url === '/api/auth/logout').map((p) => p.headers.Authorization)
      expect(revocaciones).toEqual([`Bearer ${TOKEN}`, `Bearer ${TOKEN_TRAS_CAMBIO}`])
      // Nada posterior sale con el token descartado.
      await apiClient.get('/api/lecturas')
      expect(adaptador.ultima().headers.Authorization).toBeUndefined()
    })

    it.each([
      ['contraseña', () => useAuthStore.getState().login('farmaceutico@upc.pe', 'Secreta-2026'), '/api/auth/login'],
      ['Google', () => useAuthStore.getState().loginConGoogle('id-token-de-google'), '/api/auth/google'],
      ['código por correo', () => useAuthStore.getState().verificarCodigo('desafio-1', '123456'), '/api/auth/login/verificar'],
    ])('un login con %s pendiente al cerrar sesión no la abre', async (_, entrar, url) => {
      const liberar = retenerRespuesta(url)

      const intento = entrar()
      useAuthStore.getState().logout({ revocar: false })
      liberar()
      await intento.catch(() => {})
      await esperarMicrotasks()

      expect(useAuthStore.getState().autenticado).toBe(false)
      expect(getAccessToken()).toBeNull()
      expect(adaptador.peticiones.filter((p) => p.url === '/api/auth/logout').map((p) => p.headers.Authorization))
        .toEqual([`Bearer ${TOKEN}`])
    })
  })

  describe('CS-04 (HU-40 esc. 3): tras el logout, el tiempo real no reutiliza el token', () => {
    it('el flujo SSE no pide un ticket nuevo con el token retirado', async () => {
      vi.useFakeTimers()
      vi.stubGlobal('EventSource', EventSourceFalso)
      await useAuthStore.getState().login('farmaceutico@upc.pe', 'Secreta-2026')
      const cancelar = suscribirseTiempoReal({})
      try {
        await vi.waitFor(() => expect(EventSourceFalso.instancias).toHaveLength(1))
        const tickets = () => adaptador.peticiones.filter((p) => p.url === '/api/auth/sse-ticket').length
        expect(tickets()).toBe(1)

        useAuthStore.getState().logout()
        // El backend corta el stream de la sesión cerrada (BE-010) y la red cae.
        EventSourceFalso.instancias[0].emitir('sesion_expirada')
        EventSourceFalso.instancias[0].onerror?.()
        await vi.advanceTimersByTimeAsync(REINTENTO_MAX_MS * 2)

        expect(tickets()).toBe(1)
        expect(EventSourceFalso.instancias).toHaveLength(1)
      } finally {
        cancelar()
      }
    })
  })

  describe('CS-05 (HU-40 esc. 2 y 3): un token rechazado lleva al login una sola vez, sin bucles', () => {
    it('varios 401 simultáneos cierran la sesión, avisan de la expiración y no generan más peticiones', async () => {
      await useAuthStore.getState().login('farmaceutico@upc.pe', 'Secreta-2026')
      adaptador.restaurar()
      adaptador = instalarAdaptadorFalso(() => ({ status: 401, data: { detail: 'Token expirado' } }))
      window.history.replaceState(null, '', '/cambiar-password')
      render(<App />)
      expect(await screen.findByRole('heading', { name: 'Cambiar contraseña' })).toBeInTheDocument()

      await Promise.allSettled([apiClient.get('/api/alertas'), apiClient.get('/api/lecturas'), apiClient.get('/api/dispositivos')])

      expect(await screen.findByRole('heading', { name: 'Iniciar sesión' })).toBeInTheDocument()
      await esperarAviso('status', 'Tu sesión expiró')
      expect(window.location.pathname).toBe('/login')
      await esperarMicrotasks()
      // Ni revocación (el token ya no vale) ni reintentos: solo las tres peticiones.
      expect(adaptador.peticiones.map((p) => p.url)).toEqual(['/api/alertas', '/api/lecturas', '/api/dispositivos'])
      expect(getAccessToken()).toBeNull()
      expect(useAuthStore.getState().autenticado).toBe(false)
      expect(volcadoNavegador()).not.toContain(TOKEN)
    })
  })

  describe('CS-07 (HU-40 esc. 4): el JWT no viaja en la URL del flujo SSE', () => {
    it('se canjea por un ticket efímero en un POST autenticado y solo el ticket va en la URL', async () => {
      vi.stubGlobal('EventSource', EventSourceFalso)
      await useAuthStore.getState().login('farmaceutico@upc.pe', 'Secreta-2026')
      const cancelar = suscribirseTiempoReal({})
      try {
        await vi.waitFor(() => expect(EventSourceFalso.instancias).toHaveLength(1))

        const url = new URL(EventSourceFalso.instancias[0].url, 'http://localhost')
        expect(url.pathname).toBe('/api/sse/lecturas')
        expect(url.href).not.toContain(TOKEN)
        expect([...url.searchParams.keys()]).toEqual(['ticket'])
        expect(url.searchParams.get('ticket')).toBe(TICKET_SSE)
        const canje = adaptador.peticiones.find((p) => p.url === '/api/auth/sse-ticket')
        expect(canje?.method).toBe('post')
        expect(canje?.headers.Authorization).toBe(`Bearer ${TOKEN}`)
        expect(canje?.params).toEqual({})
      } finally {
        cancelar()
      }
    })
  })
})

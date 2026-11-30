import { create } from 'zustand'

import { apiClient, getAccessToken, setAccessToken } from '@/infrastructure/api/apiClient'
import {
  decodificarSesion,
  loginConGoogle as loginConGoogleService,
  login as loginService,
  verificarCodigoLogin,
} from '@/infrastructure/auth/authService'
import type { DesafioCodigo } from '@/domain/value-objects/codigoVerificacion'
import type { SesionUsuario } from '@/infrastructure/auth/authService'
import { limpiarSesionActiva, marcarSesionActiva } from '@/infrastructure/auth/avisoSesion'
import { cambiarPassword as cambiarPasswordService } from '@/infrastructure/auth/credencialesService'
import { MODO_DEMO } from '@/infrastructure/demo/modoDemo'

interface AuthState {
  usuario: SesionUsuario | null
  autenticado: boolean
  /**
   * FE-004: contraseña temporal (alta, restablecimiento o reactivación por un
   * administrador). Hasta cambiarla, el backend responde 403 a todo lo demás.
   */
  requiereCambioPassword: boolean
  /** FE-005: falta el consentimiento de la política de privacidad vigente. */
  requierePrivacidad: boolean
  /**
   * Abre sesión, o devuelve el desafío cuando el backend exige el código
   * enviado por correo (OTP_LOGIN_ENABLED). `null` = sesión abierta.
   */
  login: (email: string, password: string, opciones?: { accesoRapidoDemo?: boolean }) => Promise<DesafioCodigo | null>
  /** Segundo paso del login con código: abre la sesión con el token emitido. */
  verificarCodigo: (desafio: string, codigo: string) => Promise<void>
  /**
   * FE-001: la sesión solo se abre con un token que el backend acaba de
   * emitir (contraseña o ID token de Google verificado en el servidor). No
   * existe una vía para instalar un token arbitrario.
   */
  loginConGoogle: (idToken: string) => Promise<void>
  /** FE-004: cambia la contraseña e instala el token nuevo que emite el backend. */
  cambiarPassword: (actual: string, nueva: string) => Promise<void>
  aceptarPrivacidad: () => Promise<void>
  /** El backend revoca el token; la sesión local se cierra igualmente. */
  rechazarPrivacidad: () => Promise<void>
  /**
   * `revocar: false` para el cierre provocado por una sesión ya expirada:
   * el token no sirve, así que pedir su revocación solo produciría un 401.
   */
  logout: (opciones?: { revocar?: boolean }) => void
}

/**
 * HU-40 esc. 3: época de la sesión. Cada cierre (logout, rechazo de la
 * privacidad) la incrementa; una operación que abre sesión la anota antes de
 * su `await` y, si cambió mientras tanto, no instala el token que recibe.
 */
let epocaSesion = 0

/** El usuario cerró la sesión mientras la operación que la abría estaba en vuelo. */
export class SesionCerradaDuranteOperacion extends Error {
  constructor() {
    super('La sesión se cerró antes de que llegara la respuesta')
    this.name = 'SesionCerradaDuranteOperacion'
  }
}

/** Revoca en el backend un token que ya no se va a usar (sin esperar ni fallar). */
function revocarToken(token: string): void {
  if (MODO_DEMO) return
  // La cabecera se fija a mano: el interceptor pondría el token vigente (o ninguno).
  void apiClient
    .post('/api/auth/logout', undefined, { headers: { Authorization: `Bearer ${token}` } })
    .catch(() => {
      // Sin conexión no se puede revocar; el token expirará por sí solo.
    })
}

/**
 * Centraliza los efectos de abrir sesión.
 *
 * Si el login olvida `marcarSesionActiva()`, el aviso de expiración no se arma.
 * `epoca` es la anotada antes del `await`: si hubo un cierre de sesión en
 * medio, el token recién emitido se revoca en vez de instalarse.
 */
function aplicarSesion(
  set: (estado: Partial<AuthState>) => void,
  epoca: number,
  accessToken: string,
  { requiereCambioPassword = false, requierePrivacidad = false } = {},
): void {
  if (epoca !== epocaSesion) {
    revocarToken(accessToken)
    throw new SesionCerradaDuranteOperacion()
  }
  setAccessToken(accessToken)
  marcarSesionActiva()
  set({ usuario: decodificarSesion(accessToken), autenticado: true, requiereCambioPassword, requierePrivacidad })
}

/**
 * Estado de sesión SOLO en memoria (sin persist): el stack prohíbe
 * localStorage para el JWT como mitigación de XSS (OWASP WSTG).
 */
export const useAuthStore = create<AuthState>((set) => ({
  usuario: null,
  autenticado: false,
  requiereCambioPassword: false,
  requierePrivacidad: false,

  login: async (email, password, opciones) => {
    const epoca = epocaSesion
    const respuesta = await loginService(email, password, opciones)
    if (respuesta.tipo === 'codigo') return respuesta.desafio
    const { accessToken, ...requisitos } = respuesta.sesion
    aplicarSesion(set, epoca, accessToken, requisitos)
    return null
  },

  verificarCodigo: async (desafio, codigo) => {
    const epoca = epocaSesion
    const { accessToken, ...requisitos } = await verificarCodigoLogin(desafio, codigo)
    aplicarSesion(set, epoca, accessToken, requisitos)
  },

  loginConGoogle: async (idToken) => {
    const epoca = epocaSesion
    const { accessToken, ...requisitos } = await loginConGoogleService(idToken)
    aplicarSesion(set, epoca, accessToken, requisitos)
  },

  cambiarPassword: async (actual, nueva) => {
    // El backend invalida todas las sesiones previas, incluida la actual, y
    // devuelve un token nuevo: hay que sustituirlo o la siguiente petición
    // terminaría en 401. HU-40 esc. 3: si el usuario salió mientras tanto,
    // ese token nuevo no reabre la sesión (se revoca).
    const epoca = epocaSesion
    const { accessToken, requierePrivacidad } = await cambiarPasswordService(actual, nueva)
    aplicarSesion(set, epoca, accessToken, { requierePrivacidad })
  },

  aceptarPrivacidad: async () => {
    await apiClient.post('/api/auth/privacidad/aceptar')
    set({ requierePrivacidad: false })
  },

  rechazarPrivacidad: async () => {
    // El token se retira ANTES de la llamada: el backend responde 401 a
    // propósito (revoca la sesión) y, con el token aún instalado, el
    // interceptor lo trataría como una sesión expirada.
    const token = getAccessToken()
    epocaSesion += 1
    setAccessToken(null)
    if (token && !MODO_DEMO) {
      await apiClient
        .post('/api/auth/privacidad/rechazar', undefined, { headers: { Authorization: `Bearer ${token}` } })
        .catch(() => {
          // 401 esperado: el servidor ya revocó el token.
        })
    }
    limpiarSesionActiva()
    set({ usuario: null, autenticado: false, requiereCambioPassword: false, requierePrivacidad: false })
  },

  logout: ({ revocar = true } = {}) => {
    // El backend revoca el jti del token (lista de revocación en memoria): sin
    // esta llamada, un JWT copiado del tráfico seguiría siendo válido hasta su
    // expiración aunque el usuario hubiera cerrado sesión.
    //
    // No se espera la respuesta a propósito: el estado local debe limpiarse
    // igual aunque la red falle, o un backend caído dejaría al usuario dentro.
    const token = getAccessToken()
    // HU-40 esc. 3: invalida lo que esté en vuelo (login, cambio de contraseña).
    epocaSesion += 1
    // La cabecera se fija a mano en vez de dejarla al interceptor: este lee el
    // token en un microtask, para entonces `setAccessToken(null)` ya habría
    // corrido y la petición saldría sin autenticar (401), dejando el jti sin
    // revocar. Sin conexión, la sesión local se cierra igual y el token
    // expirará por sí solo.
    if (revocar && token) revocarToken(token)
    setAccessToken(null)
    limpiarSesionActiva()
    set({ usuario: null, autenticado: false, requiereCambioPassword: false, requierePrivacidad: false })
  },
}))

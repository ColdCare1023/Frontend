# Casos de gestión de sesión del plan de seguridad (HU-40)

Este documento define los casos de gestión de sesión web que pide el escenario 4 de HU-40: «Dado que se ejecutan los casos de gestión de sesión definidos en el plan de seguridad, cuando se inspeccionan el almacenamiento del navegador y las solicitudes posteriores al cierre de sesión, entonces no se encuentra el JWT persistido ni reutilizado, y el resultado se reporta como verificación de la estrategia de sesión, no como inmunidad frente a XSS».

Los casos automatizados están en `src/tests/seguridad/casosSesionHU40.test.tsx` (CS-01 a CS-05, CS-03b y CS-07). CS-03b tiene además un caso de interfaz en `src/tests/presentation/pages/AuthAuxiliaryPages.test.tsx`. CS-06 está en `src/tests/infrastructure/apiClient.test.ts` y CS-08 en `src/tests/application/hooks/useExpiracionSesion.test.ts`. Los casos CS-M1 a CS-M3 se ejecutan a mano sobre la build desplegada.

## Alcance del resultado

El resultado de estos casos **se informa como verificación de la estrategia de sesión, no como inmunidad frente a XSS**. Los casos comprueban dónde vive el JWT, cuándo se descarta y si se vuelve a usar. No demuestran que la aplicación resista un script inyectado: mientras la pestaña esté abierta, ese script podría hacer peticiones con el token que está en memoria. La defensa frente a XSS depende de otros controles, como la CSP `script-src 'self'` de `vercel.json` (Trusted Types figura solo en la cabecera `Content-Security-Policy-Report-Only`). Estos casos no evalúan esos controles.

## Estrategia de sesión verificada

| Elemento | Dónde está | Comportamiento |
| --- | --- | --- |
| JWT de acceso | `src/infrastructure/api/apiClient.ts:13` (variable de módulo) | Vive solo en memoria. El interceptor lo añade como `Authorization: Bearer` (l. 38). |
| Estado de sesión | `src/application/stores/authStore.ts:103` | Zustand sin `persist`. |
| Marcas del aviso de login | `src/infrastructure/auth/avisoSesion.ts` | `cf_sesion_previa` y `cf_aviso_login` en sessionStorage. Son marcas, nunca el token. |
| Recarga de la página | `RequireAuth` en `src/presentation/components/RouteGuards.tsx:14` | No hay refresh token. El contrato del backend (`src/tests/contrato/openapi-backend.json`) no expone ningún endpoint de renovación. Recargar o cerrar la pestaña obliga a autenticarse de nuevo. |
| Logout | `authStore.ts:163-182` | Incrementa la época de sesión (l. 172), pide la revocación del `jti` con la cabecera fijada a mano y no espera la respuesta. Después retira el token de memoria (l. 179) y limpia la marca. |
| Operación en vuelo al cerrar sesión | `aplicarSesion`, `authStore.ts:84-97` | Login, código, Google y cambio de contraseña anotan la época antes del `await`. Si cambió, no instalan el token recibido, lo revocan con su propia cabecera y rechazan con `SesionCerradaDuranteOperacion`. |
| 401 con la sesión vigente | `apiClient.ts:69-82` y `App.tsx:124` | Descarta el token, marca «expirada», cierra la sesión sin revocar y lleva a `/login`. |
| Tiempo real (SSE) | `src/infrastructure/sse/sseClient.ts:230-335` | El JWT se canjea por un ticket en `POST /api/auth/sse-ticket` y solo el ticket viaja en la URL del `EventSource`. |

## Casos

| ID | HU-40 | Caso | Resultado esperado | Automatización |
| --- | --- | --- | --- | --- |
| CS-01 | Esc. 1 | Login con contraseña, con contraseña y código, con Google, y cambio de contraseña. | El token no aparece en localStorage, sessionStorage, `document.cookie`, la URL ni `history.state`. No hay ningún valor con forma de JWT (`eyJ`) y nadie abre IndexedDB. sessionStorage solo contiene `cf_sesion_previa`. | Vitest, 4 pruebas |
| CS-02 | Esc. 2 | Perder la memoria: se vuelven a cargar los módulos y se entra a una ruta protegida. | No se recupera la sesión aunque sessionStorage siga ahí. No hay endpoint de renovación. `/dashboard` lleva a `/login` con el aviso «la sesión se cierra al recargar la página». | Vitest, 3 pruebas |
| CS-03 | Esc. 3 | Logout y luego llamadas protegidas. | Solo las peticiones anteriores al logout y la revocación (`/api/auth/logout`) llevan el token. Las posteriores salen sin `Authorization`. El almacenamiento queda sin token ni marca. | Vitest, 1 prueba |
| CS-03b | Esc. 3 | Logout con un cambio de contraseña o un login todavía en vuelo; la respuesta llega después. | El token que emite el backend no se instala: queda `autenticado=false` y `getAccessToken()=null`, sin marca de sesión. Se pide su revocación con ese mismo token. En la interfaz, «Cerrar sesión» durante el cambio deja al usuario en `/login` y no entra al panel. | Vitest, 4 pruebas (`casosSesionHU40.test.tsx`) y 1 (`AuthAuxiliaryPages.test.tsx`) |
| CS-04 | Esc. 3 | Logout con el flujo SSE abierto: el backend envía `sesion_expirada` y se cae la red. | No se pide otro ticket ni se abre otro `EventSource`. | Vitest, 1 prueba |
| CS-05 | Esc. 2 y 3 | Tres 401 simultáneos con la aplicación montada (`<App />`). | Login con «Tu sesión expiró», en `/login`. Solo salen las tres peticiones: ni revocación ni reintentos, así que no hay bucle. Sin token en memoria ni en almacenamiento. | Vitest, 1 prueba |
| CS-06 | Esc. 3 | Llega un 401 de una petición enviada con un token anterior cuando la pestaña ya usa otro (cambio de contraseña, o logout seguido de un nuevo login). | La sesión vigente se mantiene y no se avisa de expiración. | Vitest, 1 prueba (`apiClient.test.ts`) |
| CS-07 | Esc. 4 | Apertura del flujo SSE. | La URL es `/api/sse/lecturas?ticket=…`, sin el JWT y sin otros parámetros. El canje es un `POST` con `Authorization` y sin parámetros de consulta. | Vitest, 1 prueba |
| CS-08 | Esc. 2 | El `exp` del JWT llega a su fin con la pestaña abierta. | Se cierra la sesión desde el cliente, sin revocar (el token ya no vale), aunque el equipo se haya suspendido. | Vitest, `useExpiracionSesion.test.ts` (12 pruebas) |
| CS-M1 | Esc. 1 y 4 | Manual en coldcare.vercel.app contra Railway: login y volcado de Storage, cookies e IndexedDB en DevTools. | Ningún `eyJ` fuera de la memoria. | Pendiente |
| CS-M2 | Esc. 3 y 4 | Manual: copiar el `Authorization` antes del logout, cerrar sesión y repetir `GET /api/lecturas` con ese token. Revisar la pestaña de red después del logout. | El token reutilizado recibe 401. Las peticiones posteriores salen sin `Authorization`. Lo cubre en el backend `tests/integration/test_seguridad_api.py::test_logout_revoca_el_token`. | Pendiente en el despliegue |
| CS-M3 | Esc. 2 | Manual: login, abrir `/dashboard` y recargar. Después cerrar la pestaña y abrir la ruta de nuevo. | En los dos casos lleva a `/login`. | Pendiente en el despliegue (Playwright `e2e/login.spec.ts` solo cubre la demo) |

## Registro de ejecución

29 de noviembre de 2026, Vitest 5.0.1 en jsdom (rama `fix/F1-sesion`):

| Archivo | Resultado |
| --- | --- |
| `src/tests/seguridad/casosSesionHU40.test.tsx` | 11 aprobadas, 0 fallidas |
| `src/tests/infrastructure/apiClient.test.ts` | 6 aprobadas, 0 fallidas (incluye CS-06) |
| `src/tests/application/stores/authStore.test.ts` | 11 aprobadas, 0 fallidas |
| `src/tests/application/hooks/useExpiracionSesion.test.ts` | 12 aprobadas, 0 fallidas (CS-08) |
| `src/tests/infrastructure/sseClient.test.ts` | 11 aprobadas, 0 fallidas |
| `src/tests/presentation/guards/RouteGuards.test.tsx` | 10 aprobadas, 0 fallidas |

29 de noviembre de 2026, Vitest 5.0.1 en jsdom (rama `fix/cumplimiento-2026-11-29`, tras añadir CS-03b):

| Archivo | Resultado |
| --- | --- |
| `src/tests/seguridad/casosSesionHU40.test.tsx` | 15 aprobadas, 0 fallidas (incluye CS-03b) |
| `src/tests/presentation/pages/AuthAuxiliaryPages.test.tsx` | 10 aprobadas, 0 fallidas (incluye CS-03b en la interfaz) |
| `src/tests/infrastructure/apiClient.test.ts` | 6 aprobadas, 0 fallidas (incluye CS-06) |
| `src/tests/application/stores/authStore.test.ts` | 11 aprobadas, 0 fallidas |
| `src/tests/application/hooks/useExpiracionSesion.test.ts` | 12 aprobadas, 0 fallidas (CS-08) |
| `src/tests/infrastructure/sseClient.test.ts` | 11 aprobadas, 0 fallidas |
| `src/tests/presentation/guards/RouteGuards.test.tsx` | 10 aprobadas, 0 fallidas |

Antes de la corrección, las 5 pruebas de CS-03b fallaban: el token del cambio de contraseña reabría la sesión cerrada.

Para comprobar que los casos detectan fallos, se introdujeron tres defectos a propósito y se deshicieron después. Guardar el token en sessionStorage hizo fallar 6 casos. Poner el JWT en la URL del SSE hizo fallar CS-07. Un logout que no retira el token hizo fallar CS-03 y CS-04.

Comando:

```sh
npx vitest run src/tests/seguridad src/tests/presentation/pages/AuthAuxiliaryPages.test.tsx src/tests/infrastructure/apiClient.test.ts src/tests/application/hooks/useExpiracionSesion.test.ts
```

**Redacción del resultado para el informe:** «Los casos CS-01 a CS-08 de gestión de sesión (incluido CS-03b) se ejecutaron sin fallos. El JWT no se encontró persistido en el almacenamiento del navegador y no se reutilizó en las solicitudes posteriores al cierre de sesión. El resultado verifica la estrategia de sesión (token solo en memoria, descarte en el logout, también del token que llega de una operación en vuelo, y ante un 401, nueva autenticación tras perder el contexto). No constituye una prueba de inmunidad frente a XSS.»

## Hallazgos

1. **Defecto corregido (CS-06).** El interceptor de respuesta descartaba el token vigente ante cualquier 401 mientras hubiera sesión, aunque la petición rechazada hubiera salido con un token anterior. Una respuesta atrasada tras cambiar la contraseña, o tras un logout seguido de un nuevo login, expulsaba al usuario de una sesión válida. Ahora solo se cierra la sesión si el 401 corresponde al token que la petición envió (`apiClient.ts:69-79`).
2. **El SSE usa un ticket en la URL. Es una decisión de diseño y no se cambió.** `EventSource` no puede enviar cabeceras, así que el JWT de acceso nunca va en la URL. Lo que viaja en `?ticket=` también es un JWT, pero firmado para la audiencia SSE, con una vida de 60 s (`Backend/src/infrastructure/config.py:77`) y atado al `jti` del token que lo pidió (`Backend/src/infrastructure/security/jwt_handler.py:89-123`). El ticket puede quedar en los registros del proxy o del servidor durante esos 60 s. Esa exposición está aceptada en el diseño y no la verifican estos casos.
3. **Pendiente de decisión: revocación sin red.** El logout no espera la respuesta (`revocarToken`, `authStore.ts:67-75`). Si la red falla, el cliente deja de usar el token, pero el `jti` sigue siendo válido en el servidor hasta que expira (60 min). Reintentar la revocación al recuperar la red es una decisión de producto que no está tomada.
4. **Límites de la verificación automática.** Los casos se ejecutan en jsdom, no en un navegador real. IndexedDB se sustituye por un doble porque jsdom no lo implementa, y las cookies HttpOnly no se pueden observar desde JavaScript (la aplicación no usa cookies de sesión). La verificación en la build desplegada (CS-M1 a CS-M3) sigue pendiente.
5. **Defecto corregido (CS-03b).** Un cambio de contraseña en vuelo podía reabrir una sesión cerrada. Si el usuario pulsaba «Cerrar sesión» mientras `/api/auth/cambiar-password` estaba pendiente, el logout revocaba el token anterior, pero al llegar la respuesta se instalaba el token nuevo (válido y sin revocar) y la página navegaba a `/dashboard`. Ahora el logout incrementa una época de sesión y `aplicarSesion` descarta y revoca cualquier token que llegue de una operación iniciada antes (`authStore.ts:84-97`). El botón «Cerrar sesión» sigue activo durante el cambio a propósito: con esta guarda la salida es segura, y desactivarlo dejaría al usuario sin poder salir si la petición se queda colgada.

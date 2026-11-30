/**
 * Preferencia del riel lateral (expandido/colapsado). Vive aparte del layout
 * para que el esqueleto de carga (App.tsx) reserve el mismo ancho sin
 * descargar AppLayout: así el contenido no salta al terminar de cargar.
 */
export const CLAVE_SIDEBAR = 'coldcare-sidebar'
export const ANCHO_EXPANDIDO = 240
export const ANCHO_COLAPSADO = 72

/** Preferencia guardada, o `null` si la persona nunca eligió. */
export function leerPreferenciaSidebar(): boolean | null {
  try {
    const valor = window.localStorage.getItem(CLAVE_SIDEBAR)
    return valor === 'colapsado' ? true : valor === 'expandido' ? false : null
  } catch {
    return null
  }
}

/**
 * Colapsado al arrancar: solo si la persona lo eligió. Por defecto el riel
 * va expandido en todo escritorio (antes compacto en 1024–1279, DIRECTION §7):
 * los íconos solos no se entienden. A 1024 px quedan ~784 px de contenido;
 * verificado sin scroll horizontal en todas las rutas (e2e full-role-matrix).
 */
export function leerColapsado(): boolean {
  return leerPreferenciaSidebar() ?? false
}

export function guardarColapsado(colapsado: boolean): void {
  try {
    window.localStorage.setItem(CLAVE_SIDEBAR, colapsado ? 'colapsado' : 'expandido')
  } catch {
    // La preferencia es opcional.
  }
}

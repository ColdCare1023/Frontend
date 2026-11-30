import { tienePermiso, type Rol } from '@/domain/value-objects/Rol'

/**
 * HU-41 esc. 2: roles que ven cada acción de escritura (botón) del frontend,
 * además del administrador, que accede a todo (`tienePermiso`). Debe coincidir
 * con la matriz RBAC del backend: lo comprueba
 * `src/tests/contrato/matrizAccionesEscritura.test.tsx`.
 *
 * Las escrituras que solo existen dentro de una pantalla ya limitada por rol
 * (Usuarios, Dispositivos) se rigen por su ruta (`navegacion.ts`); rectificar
 * una acción correctiva depende además del autor (`puedeRectificarAccion`).
 */
export const ACCIONES_ESCRITURA = {
  /** PATCH /api/alertas/{id}/revisar */
  reconocerAlerta: ['farmaceutico'],
  /** POST /api/alertas/{id}/acciones-correctivas */
  registrarAccionCorrectiva: ['farmaceutico'],
  /** PATCH /api/dispositivos/{id}/calibracion */
  registrarCalibracion: ['farmaceutico'],
  /** POST /api/ia/modelo/versiones, …/activar, …/desactivar */
  gestionarModeloIA: [],
  /** POST /api/trazabilidad/corrupcion/{id}/aislar */
  aislarCorrupcion: [],
} as const satisfies Record<string, readonly Rol[]>

export type AccionEscritura = keyof typeof ACCIONES_ESCRITURA

/** El rol puede ver y usar la acción (sin sesión, nunca). */
export function puedeAccion(rol: Rol | null | undefined, accion: AccionEscritura): boolean {
  return rol != null && tienePermiso(rol, [...ACCIONES_ESCRITURA[accion]])
}

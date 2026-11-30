import { useEffect, useRef } from 'react'

import { suscribirseTiempoReal, type EventoAlertaActualizada } from '@/infrastructure/sse/sseClient'

/**
 * D6 (HU-23 esc. 3 / HU-28): avisa cuando una persona reconoce, atiende o
 * rectifica ESTA alerta, quizá desde otra sesión (`alerta_actualizada`, que el
 * backend emite tras el COMMIT). Lo usan las vistas abiertas sobre una sola
 * alerta (panel y cronología): la fila de /api/alertas no cambia al rectificar,
 * así que releer la lista no basta. También llega el evento de la propia
 * sesión; quien lo use debe tolerarlo (releer es idempotente).
 */
export function useCambiosRemotosAlerta(alertaId: string, alCambiar: (evento: EventoAlertaActualizada) => void) {
  const callback = useRef(alCambiar)
  useEffect(() => {
    callback.current = alCambiar
  }, [alCambiar])

  useEffect(
    () =>
      suscribirseTiempoReal({
        onAlerta: (evento) => {
          if (evento.tipo === 'alerta_actualizada' && evento.id === alertaId) callback.current(evento)
        },
      }),
    [alertaId],
  )
}

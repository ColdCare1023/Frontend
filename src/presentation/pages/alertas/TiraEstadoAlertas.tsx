import { useTranslation } from 'react-i18next'

import { duracionLegible } from '@/lib/formato'
import { TiraEstado, type SegmentoTira } from '../../components/ui/tira-estado'
import { textoConteo } from '../../components/ui/formato-cifra'
import type { ResumenBandeja } from './logica'

/**
 * Tira de estado de Alertas (DIRECTION §5.1): 2–4 cifras rotuladas, sin una
 * frase que las repita. Si el resumen no está disponible muestra «—», nunca
 * 0: un cero sería un falso «todo en orden».
 */
export function TiraEstadoAlertas({
  resumen,
  incidentesActivos,
  estado,
  atendidasDisponibles,
}: {
  resumen: ResumenBandeja | null
  incidentesActivos: number | null
  estado: 'cargando' | 'listo' | 'error'
  /** Falló la GET de atendidas: sus dos cifras no se informan como 0. */
  atendidasDisponibles: boolean
}) {
  const { t } = useTranslation()
  const noDisponible = (
    <span title={t('alertas.resumen.noDisponible')}>
      <span aria-hidden>—</span>
      <span className="sr-only">{t('alertas.resumen.noDisponible')}</span>
    </span>
  )
  const valor = (contenido: React.ReactNode) =>
    estado === 'cargando' ? <EsqueletoEnLinea className="my-0.5 h-6 w-10" /> : estado === 'error' || !resumen ? noDisponible : contenido

  const segmentos: SegmentoTira[] = [
    {
      clave: 'criticas',
      etiqueta: t('alertas.resumen.criticasAbiertas'),
      valor: valor(resumen?.criticasAbiertas),
      tono: estado === 'listo' && (resumen?.criticasAbiertas ?? 0) > 0 ? 'critico' : 'neutro',
    },
    {
      clave: 'incidentes',
      tono: incidentesActivos === null || incidentesActivos > 0 ? 'aviso' : 'neutro',
      etiqueta: t('alertas.resumen.incidentesActivos'),
      valor:
        incidentesActivos === null ? (
          noDisponible
        ) : (
          <a
            href="#incidentes-operativos"
            aria-label={t('alertas.resumen.verIncidentes', { count: incidentesActivos })}
            className="rounded-sm underline decoration-border-strong underline-offset-4 hover:decoration-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            {incidentesActivos}
          </a>
        ),
    },
    {
      clave: 'atendidas7d',
      etiqueta: t('alertas.resumen.atendidas7d'),
      valor: atendidasDisponibles
        ? valor(resumen ? textoConteo(resumen.atendidas7d, resumen.atendidas7dTruncado) : null)
        : noDisponible,
      className: 'hidden lg:flex',
    },
    {
      clave: 'atencion',
      etiqueta: t('alertas.resumen.atencionMedia'),
      valor: atendidasDisponibles
        ? valor(resumen?.atencionMedia7d != null ? duracionLegible(resumen.atencionMedia7d) : '—')
        : noDisponible,
      // Entre 1024 y 1279 no cabe en la fila de la frase guía y quedaba sola
      // en una segunda fila.
      className: 'hidden xl:flex',
    },
  ]

  return (
    <TiraEstado
      resumir
      etiqueta={t('alertas.resumen.titulo')}
      className="mb-3 xl:mb-4"
      segmentos={segmentos}
    />
  )
}

/** Esqueleto en línea: las cifras viven dentro de `<dd>` (sin `<div>` anidado). */
function EsqueletoEnLinea({ className }: { className?: string }) {
  return <span aria-hidden className={`esqueleto inline-block rounded-(--radius-small) align-middle ${className ?? ''}`} />
}

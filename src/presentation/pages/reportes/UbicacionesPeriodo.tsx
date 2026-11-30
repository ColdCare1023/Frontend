import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { cambiosDelPeriodo, textoUbicacion, ubicacionesDelReporte, type ReporteBPA } from '@/application/hooks/useReportesBPA'
import { fechaHora } from '@/lib/formato'

const MAX_EQUIPOS = 5

/**
 * HU-51 esc. 4: ubicación de cada equipo vigente durante el periodo del
 * reporte, sus cambios dentro del periodo, quién la instaló y la referencia al
 * historial de configuración. Son los datos del objeto `ubicacion` que el JSON
 * de /api/reportes/bpa trae por equipo (backend G3), los mismos del PDF. Con un
 * backend que no los envía, no se muestra nada.
 */
export function UbicacionesPeriodo({ reporte }: { reporte: ReporteBPA }) {
  const { t } = useTranslation()
  const equipos = useMemo(() => [...ubicacionesDelReporte(reporte).entries()], [reporte])
  if (equipos.length === 0) return null

  return (
    <section aria-labelledby="reportes-ubicacion-titulo" className="px-4 pb-4 xl:px-5">
      <h3 id="reportes-ubicacion-titulo" className="text-body font-medium text-foreground">
        {t('reportes.ubicacionPeriodo')}
      </h3>
      <ul className="mt-1 divide-y divide-border">
        {equipos.slice(0, MAX_EQUIPOS).map(([equipo, ubicacion]) => {
          const texto = textoUbicacion(ubicacion)
          const cambios = cambiosDelPeriodo(ubicacion)
          const historial = ubicacion.cambios_historial_total ?? 0
          const posteriores = ubicacion.cambios_posteriores_al_periodo ?? 0
          return (
            <li key={equipo} data-equipo={equipo} className="py-2">
              <p className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <span className="codigo text-body">{equipo}</span>
                <span className={texto ? 'text-body text-foreground' : 'text-body text-muted'}>
                  {texto || t('reportes.ubicacionSinDato')}
                </span>
              </p>
              {cambios.length > 0 && (
                <ul className="mt-0.5 text-meta text-muted">
                  {cambios.map((cambio) => (
                    <li key={`${cambio.created_at}|${cambio.valor_nuevo ?? ''}`} className="nums">
                      {t('reportes.ubicacionCambio', {
                        anterior: cambio.valor_anterior || '—',
                        nuevo: cambio.valor_nuevo || '—',
                        fecha: fechaHora(cambio.created_at),
                      })}
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-0.5 text-meta text-faint">
                {[
                  ubicacion.instalado_por_nombre && t('reportes.ubicacionInstalador', { nombre: ubicacion.instalado_por_nombre }),
                  historial > 0 && t('reportes.ubicacionHistorial', { count: historial }),
                  posteriores > 0 && t('reportes.ubicacionPosteriores', { count: posteriores }),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </li>
          )
        })}
      </ul>
      {equipos.length > MAX_EQUIPOS && (
        <p className="mt-1 text-meta text-faint">{t('reportes.masEquipos', { count: equipos.length - MAX_EQUIPOS })}</p>
      )}
    </section>
  )
}

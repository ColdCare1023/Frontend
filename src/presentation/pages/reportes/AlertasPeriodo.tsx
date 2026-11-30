import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { alertasPorCaptura, type ReporteBPA } from '@/application/hooks/useReportesBPA'
import { fechaHora } from '@/lib/formato'
import { RiskBadge } from '../../components/RiskBadge'

/**
 * HU-38 esc. 3: alertas del periodo con la hora de CAPTURA de su lectura
 * inicial (`capturada_en`), la que las ancla en el periodo del reporte (igual
 * que el PDF), y la hora en que el backend las registró. Sin `capturada_en`
 * (backend anterior) se dice, en vez de presentar el registro como captura.
 */
export function AlertasPeriodo({ reporte, total }: { reporte: ReporteBPA; total?: number }) {
  const { t } = useTranslation()
  const alertas = useMemo(() => alertasPorCaptura(reporte), [reporte])
  if (alertas.length === 0) return null

  return (
    <section aria-labelledby="reportes-alertas-titulo" className="px-4 pb-4 xl:px-5">
      <h3 id="reportes-alertas-titulo" className="text-body font-medium text-foreground">
        {t('reportes.alertasPeriodo.titulo')}
      </h3>
      <p className="text-meta text-faint">{t('reportes.alertasPeriodo.nota')}</p>
      {reporte.alertas_truncadas && typeof total === 'number' && total > alertas.length && (
        <p className="text-meta text-muted">
          {t('reportes.alertasPeriodo.recortadas', { n: alertas.length.toLocaleString('es-PE'), total: total.toLocaleString('es-PE') })}
        </p>
      )}
      <div className="mt-1 max-h-72 overflow-auto rounded-(--radius-field) border border-border">
        <table className="w-full text-left text-meta">
          <thead className="sticky top-0 bg-surface-sunken">
            <tr className="h-9">
              {(['horaCaptura', 'horaRegistro'] as const).map((clave) => (
                <th key={clave} scope="col" className="px-3 font-medium whitespace-nowrap text-muted">
                  {t(`reportes.alertasPeriodo.${clave}`)}
                </th>
              ))}
              <th scope="col" className="px-3 font-medium whitespace-nowrap text-muted">{t('historial.dispositivo')}</th>
              <th scope="col" className="px-3 font-medium whitespace-nowrap text-muted">{t('reportes.alertasPeriodo.nivel')}</th>
              <th scope="col" className="px-3 font-medium whitespace-nowrap text-muted">{t('reportes.alertasPeriodo.estado')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {alertas.map((alerta) => (
              <tr key={alerta.id} className="h-10">
                <td className="nums px-3 whitespace-nowrap text-foreground">
                  {alerta.capturada_en ? (
                    <time data-hora="captura" dateTime={alerta.capturada_en}>{fechaHora(alerta.capturada_en)}</time>
                  ) : (
                    <span className="text-muted">{t('reportes.alertasPeriodo.sinCaptura')}</span>
                  )}
                </td>
                <td className="nums px-3 whitespace-nowrap text-muted">
                  {alerta.created_at ? <time data-hora="registro" dateTime={alerta.created_at}>{fechaHora(alerta.created_at)}</time> : '—'}
                </td>
                <td className="codigo px-3">{alerta.device_id}</td>
                <td className="px-3"><RiskBadge nivel={alerta.nivel_riesgo} detalle={false} /></td>
                <td className="px-3">{t(`alertas.estadoAlerta.${alerta.estado}`)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

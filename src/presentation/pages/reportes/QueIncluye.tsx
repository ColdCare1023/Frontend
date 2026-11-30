import { useTranslation } from 'react-i18next'

import { cn } from '@/lib/utils'

/** Qué trae el reporte: una lista simple dentro de su sección plegable. */
export function QueIncluye({ className }: { className?: string }) {
  const { t } = useTranslation()
  const filas = ['reportes.incluyeLecturas', 'reportes.incluyeAlertas', 'reportes.incluyeTrazabilidad'] as const
  return (
    <div className={cn('text-body text-foreground', className)}>
      <ul className="list-disc space-y-1 pl-5">
        {filas.map((clave) => (
          <li key={clave}>{t(clave)}</li>
        ))}
      </ul>
      <p className="mt-2 text-meta text-muted">{t('reportes.notaPdf')}</p>
    </div>
  )
}

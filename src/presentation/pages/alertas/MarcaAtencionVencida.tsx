import { useTranslation } from 'react-i18next'

import { atencionVencida, type AlertaTermica } from '@/domain/entities/AlertaTermica'
import { cn } from '@/lib/utils'
import { useVencido } from '../../hooks/useReloj'

/**
 * HU-21 esc. 3: marca «Vencida» de una alerta sin atención más allá del
 * tiempo operativo. Además de `atencion_vencida` del backend, un temporizador
 * la muestra en el instante en que pasa `atencion_vence_en`, sin esperar a
 * releer el listado (un dashboard sin eventos no se repinta solo). Sin los
 * campos (backend anterior) no muestra nada.
 */
export function MarcaAtencionVencida({ alerta, className, prefijo = '' }: {
  alerta: AlertaTermica
  className?: string
  prefijo?: string
}) {
  const { t } = useTranslation()
  const vencidaPorReloj = useVencido(alerta.atencion_vence_en, 0)
  if (alerta.estado === 'atendida' || !(vencidaPorReloj || atencionVencida(alerta))) return null
  return (
    <span className={cn('font-semibold text-critical', className)}>
      {prefijo}
      {alerta.sin_atencion_minutos
        ? t('alertas.atencionVencida', { minutos: alerta.sin_atencion_minutos })
        : t('alertas.atencionVencidaSinPlazo')}
    </span>
  )
}

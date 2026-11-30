import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Download, FileDown } from 'lucide-react'

import { resumenCompleto, resumenParcial, type ReporteBPA, type ResumenReporteBPA } from '@/application/hooks/useReportesBPA'
import { fechaCorta } from '@/lib/formato'
import {
  conteoAlertas,
  conteoAlertasDeAgregado,
  equiposDe,
  tiempoDeAgregado,
  tiempoEnRango,
  type TiempoEnRango,
} from '@/lib/resumenReporte'
import { cn } from '@/lib/utils'
import { EstadoError, EstadoVacio } from '../../components/EstadoPagina'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { ContadorAnimado } from '../../components/ui/cifra-animada'
import { Detalles } from '../../components/ui/detalles'
import { Esqueleto } from '../../components/ui/esqueleto'
import { BarraTiempoEnRango } from './BarraTiempoEnRango'
import { CurvaMiniReporte } from './CurvaMiniReporte'
import { textoDuracion, textoPorcentaje } from './formatoReporte'
import { AlertasPeriodo } from './AlertasPeriodo'
import { UbicacionesPeriodo } from './UbicacionesPeriodo'

const MAX_EQUIPOS = 5

function EsqueletoResumen({ className }: { className?: string }) {
  const { t } = useTranslation()
  return (
    <section aria-busy className={cn('esqueleto-diferido flex flex-col', className)}>
      <span className="sr-only" role="status">{t('app.cargando')}</span>
      <div aria-hidden className="border-b border-border px-4 py-3 xl:px-5"><Esqueleto className="h-5 w-44" /></div>
      <div aria-hidden className="space-y-4 p-4 xl:p-5">
        <div className="grid grid-cols-3 gap-3">{[0, 1, 2].map((i) => <Esqueleto key={i} className="h-14" />)}</div>
        <Esqueleto className="h-3 w-full rounded-full" />
        <Esqueleto className="h-24 w-full" />
      </div>
      <div aria-hidden className="mt-auto flex gap-2 border-t border-border px-4 py-3 xl:px-5">
        {[0, 1, 2].map((i) => <Esqueleto key={i} className="h-8 w-28" />)}
      </div>
    </section>
  )
}

export interface PropsResumenReporte {
  reporte: ReporteBPA | null
  cargando: boolean
  mensajeError: string | null
  origen: 'auto' | 'usuario' | null
  generacion: number
  desactualizada: string | null
  descargandoPdf: boolean
  onPdf: () => void
  onCsv: () => void
  onJson: () => void
  onReintentar: () => void
  onUsar30?: () => void
  className?: string
}

/** Columna de resultado (7/12): resumen del periodo, tiempo en rango y descargas. */
export function ResumenReporte(props: PropsResumenReporte) {
  const { reporte, cargando, mensajeError, className } = props
  const { t } = useTranslation()

  if (cargando) return <EsqueletoResumen className={className} />
  if (mensajeError) {
    return (
      <div className={className}>
        <EstadoError mensaje={mensajeError}>
          <Button variant="secondary" size="sm" className="mt-3" onClick={props.onReintentar}>
            {t('comunes.reintentar')}
          </Button>
        </EstadoError>
      </div>
    )
  }
  if (!reporte) return null
  return <ContenidoResumen {...props} reporte={reporte} />
}

function ContenidoResumen({
  reporte,
  origen,
  generacion,
  desactualizada,
  descargandoPdf,
  onPdf,
  onCsv,
  onJson,
  onUsar30,
  className,
}: PropsResumenReporte & { reporte: ReporteBPA }) {
  const { t, i18n } = useTranslation()
  // HU-38: con el resumen del backend las cifras cubren TODO el periodo; solo
  // sin él (backend anterior) un listado recortado deja el resumen parcial.
  const agregado = resumenCompleto(reporte)
  const parcial = resumenParcial(reporte)
  const tiempo = useMemo(
    () =>
      agregado
        ? tiempoDeAgregado(agregado.tiempo)
        : tiempoEnRango(reporte.lecturas, reporte.fecha_desde, reporte.fecha_hasta, { parcial }),
    [reporte, agregado, parcial],
  )
  const alertas = useMemo(
    () => (agregado ? conteoAlertasDeAgregado(agregado.alertas_por_nivel, agregado.alertas_por_estado) : conteoAlertas(reporte.alertas)),
    [reporte, agregado],
  )
  const equipos = useMemo(
    () => (reporte.device_id ? [] : agregado ? agregado.por_equipo.map((e) => e.device_id) : equiposDe(reporte.lecturas)),
    [reporte, agregado],
  )
  const totales = {
    lecturas: agregado?.total_lecturas ?? reporte.lecturas.length,
    alertas: agregado?.total_alertas ?? reporte.alertas.length,
    registros: agregado?.total_registros_trazabilidad ?? reporte.registros_trazabilidad.length,
  }
  const vacio = totales.lecturas === 0 && totales.alertas === 0 && totales.registros === 0
  const cifras = [
    ['reportes.lecturas', totales.lecturas],
    ['reportes.alertas', totales.alertas],
    ['reportes.registrosTrazabilidad', totales.registros],
  ] as const
  // Solo el detalle por fila del JSON se recorta; se dice en una línea.
  const listadoRecortado = Boolean(agregado && (reporte.lecturas_truncadas || reporte.trazabilidad_truncada))
  const limite = (reporte.limite_por_coleccion ?? 0).toLocaleString('es-PE')

  return (
    <section
      id="reportes-resumen"
      aria-labelledby="reportes-resumen-titulo"
      className={cn('flex min-w-0 flex-col animate-(--animate-swap)', className)}
    >
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-border px-4 py-3 xl:px-5">
        <h2 id="reportes-resumen-titulo" className="text-title text-foreground">{t('reportes.resumen')}</h2>
        <p className="nums text-meta text-faint">
          {fechaCorta(reporte.fecha_desde)} – {fechaCorta(reporte.fecha_hasta)} ·{' '}
          {reporte.device_id ? <span className="codigo">{reporte.device_id}</span> : t('reportes.todosLosEquipos')}
        </p>
        {desactualizada && <p className="basis-full text-meta text-warning-700">{desactualizada}</p>}
      </header>

      {parcial && (
        <div
          role={origen === 'auto' ? 'status' : 'alert'}
          className="mx-4 mt-4 rounded-(--radius-field) bg-critical-tint px-3 py-2 text-meta text-critical xl:mx-5"
        >
          <p className="font-semibold">
            {t('reportes.truncadoTitulo', { limite: (reporte.limite_por_coleccion ?? 0).toLocaleString('es-PE') })}
          </p>
          <p className="mt-1">
            {t('reportes.truncadoDetalle', {
              colecciones: [
                reporte.lecturas_truncadas && t('reportes.lecturas'),
                reporte.alertas_truncadas && t('reportes.alertas'),
                reporte.trazabilidad_truncada && t('reportes.registrosTrazabilidad'),
              ]
                .filter(Boolean)
                .join(', '),
            })}
          </p>
        </div>
      )}

      <div className="space-y-3 px-3 py-3 sm:px-4">
        <dl className="grid grid-cols-3 divide-x divide-border">
          {cifras.map(([clave, cantidad]) => (
            <div key={clave} className="flex min-w-0 flex-col justify-between gap-1 px-3 first:pl-0 sm:px-4">
              <dt className="text-meta text-muted">{t(clave)}</dt>
              <dd className="nums text-title text-foreground">
                <ContadorAnimado valor={cantidad} clave={generacion} formato={(n) => Math.round(n).toLocaleString('es-PE')} />
              </dd>
            </div>
          ))}
        </dl>
      </div>
      {agregado && <CifrasPeriodo resumen={agregado} />}
      <UbicacionesPeriodo reporte={reporte} />
      <AlertasPeriodo reporte={reporte} total={agregado?.total_alertas} />
      <div className="grid grid-cols-2 gap-2 px-4 pb-4 sm:flex sm:flex-wrap sm:items-center xl:px-5">
        <h3 className="sr-only">{t('reportes.descargas')}</h3>
        <Button size="sm" className="col-span-2 w-full max-sm:h-11 sm:w-auto" aria-busy={descargandoPdf} disabled={descargandoPdf} onClick={onPdf}>
          <FileDown />
          <span key={descargandoPdf ? 'pdf-on' : 'pdf-off'} className="animate-(--animate-swap)">
            {descargandoPdf ? t('reportes.generandoPdf') : t('reportes.descargarPdf')}
          </span>
        </Button>
        <Detalles className="col-span-2 min-w-0" titulo={t('registros.otrosFormatos')}>
          <div className="mb-2 flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" className="max-sm:h-11" onClick={onCsv}>
              <Download />
              {t('reportes.descargarCsv')}
            </Button>
            <Button variant="secondary" size="sm" className="max-sm:h-11" onClick={onJson}>
              <Download />
              {t('reportes.descargarJson')}
            </Button>
          </div>
          <p className="max-w-[72ch] text-meta text-muted">{t('reportes.notaFormatos')}</p>
        </Detalles>
        {listadoRecortado && (
          <p className="col-span-2 max-w-[72ch] text-meta text-muted">{t('reportes.notaListadoRecortado', { limite })}</p>
        )}
      </div>

      <div className="px-4 pb-4 xl:px-5">
        {vacio ? (
          <EstadoVacio ilustracion="sin-datos" titulo={t('reportes.sinLecturas')} detalle={t('reportes.sinLecturasDetalle')} className="shadow-none">
            {onUsar30 && (
              <Button variant="secondary" size="sm" onClick={onUsar30}>
                {t('reportes.usar30')}
              </Button>
            )}
          </EstadoVacio>
        ) : (
          <Detalles titulo={t('lectura.datosReporte')}>
            <div className="space-y-4 pt-2">
              {totales.lecturas > 0 && <BarraTiempoEnRango tiempo={tiempo} parcial={parcial} clave={generacion} />}
              <CurvaMiniReporte
                lecturas={reporte.lecturas}
                agregado={
                  agregado
                    ? { serie: agregado.serie, minimo: agregado.temp_minima, maximo: agregado.temp_maxima, promedio: agregado.temp_promedio }
                    : null
                }
                clave={generacion}
              />
              {alertas.criticas + alertas.preventivas + alertas.pendientes > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-meta text-muted">{t('reportes.alertas')}</span>
                  {alertas.criticas > 0 && <Badge variant="critical">{t('reportes.alertasDesglose.criticas', { count: alertas.criticas })}</Badge>}
                  {alertas.preventivas > 0 && <Badge variant="warn">{t('reportes.alertasDesglose.preventivas', { count: alertas.preventivas })}</Badge>}
                  {alertas.pendientes > 0 && <Badge variant="outline">{t('reportes.alertasDesglose.pendientes', { count: alertas.pendientes })}</Badge>}
                </div>
              )}
              {equipos.length >= 2 && (
                <PorEquipo reporte={reporte} agregado={agregado} equipos={equipos} parcial={parcial} idioma={i18n.resolvedLanguage} />
              )}
            </div>
          </Detalles>
        )}
      </div>
    </section>
  )
}

function PorEquipo({
  reporte,
  agregado,
  equipos,
  parcial,
  idioma,
}: {
  reporte: ReporteBPA
  agregado: ResumenReporteBPA | null
  equipos: string[]
  parcial: boolean
  idioma: string | undefined
}) {
  const { t } = useTranslation()
  const filas = useMemo(
    () =>
      equipos.slice(0, MAX_EQUIPOS).map((equipo) => {
        const delResumen = agregado?.por_equipo.find((e) => e.device_id === equipo)?.tiempo
        const tiempo: TiempoEnRango = delResumen
          ? tiempoDeAgregado(delResumen)
          : tiempoEnRango(
              reporte.lecturas.filter((l) => l.device_id === equipo),
              reporte.fecha_desde,
              reporte.fecha_hasta,
              { parcial },
            )
        return { equipo, tiempo }
      }),
    [equipos, reporte, agregado, parcial],
  )
  return (
    <div>
      <h3 className="text-body font-medium text-foreground">{t('reportes.porEquipo')}</h3>
      <ul className="mt-1 divide-y divide-border">
        {filas.map(({ equipo, tiempo }) => (
          // La barra ocupa el ancho libre (antes 96 px fijos); código y cifra
          // en columnas fijas para que todas las barras empiecen y acaben igual.
          <li key={equipo} className="grid h-11 grid-cols-[7.5rem_minmax(0,1fr)_3.5rem] items-center gap-3">
            <span className="codigo truncate text-body" title={equipo}>{equipo}</span>
            <BarraTiempoEnRango tiempo={tiempo} compacta />
            <span className="nums text-right text-meta text-muted">{textoPorcentaje(tiempo.porcentajes.enRango, idioma)}</span>
          </li>
        ))}
      </ul>
      {equipos.length > MAX_EQUIPOS && (
        <p className="mt-1 text-meta text-faint">{t('reportes.masEquipos', { count: equipos.length - MAX_EQUIPOS })}</p>
      )}
    </div>
  )
}

/**
 * HU-38: lo que el resumen cubre del periodo COMPLETO además de los totales:
 * lecturas fuera de rango, tramos sin datos, incidentes, acciones correctivas
 * e integridad. Una fuente no disponible se dice, no se muestra como cero.
 */
function CifrasPeriodo({ resumen }: { resumen: ResumenReporteBPA }) {
  const { t } = useTranslation()
  const numero = (n: number) => n.toLocaleString('es-PE')
  const noDisponible = t('reportes.cifras.noDisponible')
  const verificacion = resumen.ultima_verificacion
  const filas: [string, string][] = [
    [
      t('reportes.cifras.fuera'),
      resumen.lecturas_fuera_rango > 0
        ? t('reportes.cifras.fueraValor', {
            n: numero(resumen.lecturas_fuera_rango),
            bajo: numero(resumen.lecturas_bajo_rango),
            sobre: numero(resumen.lecturas_sobre_rango),
          })
        : t('reportes.cifras.ninguna'),
    ],
    [
      t('reportes.cifras.sinDatos'),
      resumen.brechas == null
        ? noDisponible
        : resumen.brechas.total > 0
          ? t('reportes.cifras.sinDatosValor', { count: resumen.brechas.total, duracion: textoDuracion(resumen.brechas.segundos * 1000) })
          : t('reportes.cifras.ninguno'),
    ],
    [t('reportes.cifras.incidentes'), resumen.incidentes == null ? noDisponible : numero(resumen.incidentes)],
    [t('reportes.cifras.acciones'), resumen.acciones_correctivas == null ? noDisponible : numero(resumen.acciones_correctivas)],
    [
      t('reportes.cifras.integridad'),
      verificacion
        ? t(verificacion.resultado === 'integra' ? 'reportes.cifras.integridadOk' : 'reportes.cifras.integridadFalla', {
            fecha: verificacion.realizada_en,
          })
        : t('reportes.cifras.integridadSinVerificar'),
    ],
  ]
  return (
    <dl className="mx-4 mb-4 grid grid-cols-1 gap-x-6 gap-y-1.5 border-t border-border pt-3 text-meta sm:grid-cols-2 xl:mx-5">
      {filas.map(([rotulo, valor]) => (
        <div key={rotulo} className="flex min-w-0 items-baseline justify-between gap-3">
          <dt className="text-muted">{rotulo}</dt>
          <dd className="nums text-right text-foreground">{valor}</dd>
        </div>
      ))}
    </dl>
  )
}

import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { CircleCheck } from 'lucide-react'

import type { CambiosRectificacion, ResultadoAccionAlerta, ResultadoRectificacion } from '@/application/hooks/useAlertas'
import { useCambiosRemotosAlerta } from '@/application/hooks/useCambiosRemotosAlerta'
import type { AccionCorrectiva, AlertaTermica } from '@/domain/entities/AlertaTermica'
import { fechaHoraCompacta } from '@/lib/formato'
import { RiskBadge } from '../../components/RiskBadge'
import { Button } from '../../components/ui/button'
import { PuntoEstado } from '../../components/ui/estado'
import { PanelPestana, Pestanas } from '../../components/ui/pestanas'
import {
  SidePanel,
  SidePanelBody,
  SidePanelContent,
  SidePanelDescription,
  SidePanelFooter,
  SidePanelHeader,
  SidePanelTitle,
} from '../../components/ui/side-panel'
import { CronologiaAtencion } from './CronologiaAtencion'
import { EvidenciaPanel } from './EvidenciaAlerta'
import { FormularioAccionCorrectiva } from './FormularioAccionCorrectiva'
import { BORRADOR_VACIO, type BorradorAccion, type PestanaPanel, type PuedeRectificar } from './tipos'
import { tituloAlerta } from './tituloAlerta'

/**
 * El badge ya dice «Excursión crítica»: el título no lo repite.
 * «Excursión crítica: la temperatura…» pasa a «La temperatura…».
 */
function sinPrefijoRiesgo(titulo: string, riesgo: string | null): string {
  if (!riesgo || !titulo.toLowerCase().startsWith(`${riesgo.toLowerCase()}:`)) return titulo
  const resto = titulo.slice(riesgo.length + 1).trim()
  return resto ? conGrados(resto.charAt(0).toUpperCase() + resto.slice(1)) : titulo
}

/** El backend escribe «2-8 C.»: se muestra «2–8 °C.» sin cortes. */
function conGrados(texto: string): string {
  return texto.replace(/(\d)\s?-\s?(\d)/g, '$1\u2060–\u2060$2').replace(/(\d)\s?C(?=[\s.,;]|$)/g, '$1\u00a0°C')
}

/** «Registrada» se ve un instante antes de pasar a la cronología. */
const PAUSA_REGISTRADA_MS = 600

const TONO_ESTADO = { pendiente: 'neutro', reconocida: 'neutro', atendida: 'normal' } as const

export interface PropsPanelAlerta {
  alerta: AlertaTermica | null
  pestanaInicial: PestanaPanel
  /** Acción disponible para este rol (la página ya aplicó el RBAC). */
  puedeRegistrar: boolean
  reconocer?: (id: string) => Promise<ResultadoAccionAlerta>
  mostrarEnlaceHistorial?: boolean
  puedeRectificar: PuedeRectificar
  /** HU-28: el rol puede abrir /trazabilidad para verificar la cadena del equipo. */
  puedeVerificarCadena?: boolean
  borradores: Map<string, BorradorAccion>
  onCerrar: () => void
  /** Devuelve el foco (al disparador o, si ya no existe, a un destino estable). */
  onDevolverFoco: () => void
  registrarAccion: (alertaId: string, datos: BorradorAccion) => Promise<ResultadoAccionAlerta>
  obtenerCiclo: (alertaId: string) => Promise<AccionCorrectiva[]>
  rectificarAccion?: (accionId: string, cambios: CambiosRectificacion, motivo: string) => Promise<ResultadoRectificacion>
}

/**
 * Panel lateral de una alerta (Cult UI Side Panel, 480 px; pantalla completa
 * en móvil): evidencia arriba y dos pestañas, «Acción correctiva» y
 * «Cronología». Deja la lista visible detrás; la fila que lo abrió queda
 * seleccionada y recupera el foco al cerrar (continuidad espacial).
 */
export function PanelAlerta(props: PropsPanelAlerta) {
  const { alerta, pestanaInicial, onCerrar, onDevolverFoco } = props
  return (
    <SidePanel open={alerta !== null} onOpenChange={(abierto) => !abierto && onCerrar()}>
      <SidePanelContent
        data-panel-alerta=""
        className="max-sm:max-w-none"
        onKeyDown={(evento) => {
          // Un diálogo anidado o un control que ya consumió Escape conserva la tecla.
          if (evento.key !== 'Escape' || evento.defaultPrevented || evento.nativeEvent.isComposing) return
          if (!(evento.target instanceof Element) || evento.target.closest('[role="dialog"]') !== evento.currentTarget) return
          evento.preventDefault()
          onCerrar()
        }}
        onOpenAutoFocus={(evento) => {
          evento.preventDefault()
          // Acción: primer campo. Cronología: la pestaña activa o, sin pestañas, su título.
          const destino =
            (pestanaInicial === 'accion' ? document.getElementById('accion-decision') : null) ??
            document.querySelector<HTMLElement>('[data-panel-alerta] [role="tab"][aria-selected="true"]') ??
            document.querySelector<HTMLElement>('[data-panel-alerta] [data-foco-cronologia]')
          destino?.focus()
        }}
        onCloseAutoFocus={(evento) => {
          evento.preventDefault()
          onDevolverFoco()
        }}
      >
        {alerta && <ContenidoPanel key={alerta.id} {...props} alerta={alerta} />}
      </SidePanelContent>
    </SidePanel>
  )
}

function ContenidoPanel({
  alerta,
  pestanaInicial,
  puedeRegistrar,
  reconocer,
  mostrarEnlaceHistorial = true,
  puedeRectificar,
  puedeVerificarCadena = false,
  borradores,
  onCerrar,
  registrarAccion,
  obtenerCiclo,
  rectificarAccion,
}: PropsPanelAlerta & { alerta: AlertaTermica }) {
  const { t, i18n } = useTranslation()
  const idBase = useId()
  // La pestaña Acción existe si el rol puede registrar y la alerta no estaba
  // atendida al abrir; tras registrar desaparece (la alerta ya está atendida).
  const [conAccion, setConAccion] = useState(puedeRegistrar && alerta.estado !== 'atendida')
  const [pestana, setPestana] = useState<PestanaPanel>(conAccion ? pestanaInicial : 'cronologia')
  const [direccion, setDireccion] = useState<1 | -1>(1)
  const [registrada, setRegistrada] = useState(false)
  const [reconociendo, setReconociendo] = useState(false)
  const [resultadoReconocer, setResultadoReconocer] = useState<ResultadoAccionAlerta | null>(null)
  const [borrador, setBorrador] = useState<BorradorAccion>(() => borradores.get(alerta.id) ?? BORRADOR_VACIO)
  const temporizador = useRef<number | null>(null)
  const tituloCronologia = useRef<HTMLHeadingElement>(null)

  // D6 (HU-23 esc. 3): otra sesión atendió esta alerta con el panel abierto.
  // La bandeja la quita de la lista y el panel se queda con la instantánea del
  // momento de abrirlo; sin esto seguiría ofreciendo «Registrar acción» hasta
  // el 409 al guardar. El evento de la propia atención también llega (a veces
  // antes que la respuesta del POST): mientras se guarda, o si el guardado fue
  // de este panel, no cuenta como «otra persona».
  const [atendidaRemota, setAtendidaRemota] = useState(false)
  const [guardando, setGuardando] = useState(false)
  const [propia, setPropia] = useState(false)
  useCambiosRemotosAlerta(alerta.id, (evento) => {
    if (evento.estado === 'atendida') setAtendidaRemota(true)
  })
  const atendidaFuera = conAccion && !guardando && !propia && (atendidaRemota || alerta.estado === 'atendida')
  const mostrarAccion = conAccion && !atendidaFuera
  const estadoVisible = atendidaFuera ? 'atendida' : alerta.estado

  const guardar = async (datos: BorradorAccion) => {
    setGuardando(true)
    try {
      const resultado = await registrarAccion(alerta.id, datos)
      // En el mismo turno que `guardando = false` (React agrupa): no hay un
      // render intermedio que tome la atención propia por ajena.
      if (resultado === 'ok') setPropia(true)
      return resultado
    } finally {
      setGuardando(false)
    }
  }

  useEffect(() => {
    if (!atendidaFuera) return
    // El formulario que tenía el foco desapareció: el foco sigue en el panel.
    const dialogo = tituloCronologia.current?.closest('[role="dialog"]')
    if (dialogo && !dialogo.contains(document.activeElement)) tituloCronologia.current?.focus()
  }, [atendidaFuera])

  useEffect(
    () => () => {
      if (temporizador.current !== null) window.clearTimeout(temporizador.current)
    },
    [],
  )

  const cambiarPestana = (siguiente: PestanaPanel) => {
    setDireccion(siguiente === 'cronologia' ? 1 : -1)
    setPestana(siguiente)
  }

  const actualizarBorrador = (siguiente: BorradorAccion) => {
    setBorrador(siguiente)
    borradores.set(alerta.id, siguiente)
  }

  const alRegistrar = () => {
    borradores.delete(alerta.id)
    setRegistrada(true)
    temporizador.current = window.setTimeout(() => {
      temporizador.current = null
      setConAccion(false)
      setDireccion(1)
      setPestana('cronologia')
    }, PAUSA_REGISTRADA_MS)
  }

  const cronologia = (
    <>
      <SidePanelBody className="space-y-4 px-4 py-4 sm:px-6 sm:py-5">
        {atendidaFuera && (
          <p role="status" className="rounded-(--radius-field) bg-surface-sunken px-3 py-2 text-body text-foreground">
            {t('alertas.atendidaPorOtraSesion')}
          </p>
        )}
        {registrada && (
          <p
            role="status"
            className="flex items-center gap-2 rounded-(--radius-field) bg-success-100 px-3 py-2 text-body text-success-700"
          >
            <CircleCheck aria-hidden className="size-4 shrink-0" />
            {t('alertas.accionRegistrada')}
          </p>
        )}
        <CronologiaAtencion
          alerta={alerta}
          obtenerCiclo={obtenerCiclo}
          rectificarAccion={rectificarAccion}
          puedeRectificar={puedeRectificar}
          resaltarNueva={registrada}
          puedeVerificarCadena={puedeVerificarCadena}
          onSalir={onCerrar}
        />
      </SidePanelBody>
      <SidePanelFooter className="items-stretch px-4 sm:items-center sm:justify-between sm:px-6">
        {mostrarEnlaceHistorial && (
          <Link
            to="/historial"
            onClick={onCerrar}
            className="inline-flex min-h-11 items-center justify-center rounded-(--radius-field) text-body font-medium text-primary-text underline decoration-primary/40 underline-offset-4 transition-colors duration-(--duration-micro) hover:decoration-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:min-h-9"
          >
            {t('alertas.panel.verHistorial')}
          </Link>
        )}
        <Button variant="ghost" onClick={onCerrar}>
          {t('comunes.cerrar')}
        </Button>
      </SidePanelFooter>
    </>
  )

  return (
    <>
      <SidePanelHeader className="border-b-0 px-4 pt-4 pb-0 pr-14 sm:px-6 sm:pt-5">
        <div className="flex flex-wrap items-center gap-2">
          <RiskBadge nivel={alerta.nivel_riesgo} />
          <span className="inline-flex items-center gap-1.5 text-meta text-muted">
            <PuntoEstado tono={TONO_ESTADO[estadoVisible]} />
            {t(`alertas.estadoAlerta.${estadoVisible}`)}
          </span>
        </div>
        <SidePanelTitle className="mt-2 text-balance">{sinPrefijoRiesgo(tituloAlerta(alerta, t, i18n.resolvedLanguage), alerta.nivel_riesgo ? t(`riesgo.${alerta.nivel_riesgo}`) : null)}</SidePanelTitle>
        <SidePanelDescription className="nums mt-1 text-meta text-faint">
          <span className="codigo">{alerta.device_id}</span> · {fechaHoraCompacta(alerta.created_at)}
        </SidePanelDescription>
        <EvidenciaPanel alerta={alerta} />
        {reconocer && puedeRegistrar && estadoVisible === 'pendiente' && resultadoReconocer !== 'ok' && (
          <Button
            type="button" variant="secondary" size="sm" className="mt-3" disabled={reconociendo}
            onClick={async (e) => {
              const boton = e.currentTarget
              const dialogo = boton.closest('[role="dialog"]')
              setReconociendo(true)
              try {
                const resultado = await reconocer(alerta.id)
                setResultadoReconocer(resultado)
                // Reconocer retira este botón. Mantener la secuencia de teclado dentro del mismo diálogo.
                if (resultado === 'ok' && dialogo?.isConnected && (document.activeElement === boton || document.activeElement === document.body)) {
                  const destino = dialogo.querySelector<HTMLElement>('textarea, [role="tab"][aria-selected="true"]')
                  destino?.focus()
                }
              } finally {
                setReconociendo(false)
              }
            }}
          >
            {t(reconociendo ? 'alertas.revisando' : 'alertas.reconocer')}
          </Button>
        )}
        {resultadoReconocer === 'ok' && <p role="status" className="sr-only">{t('alertas.anuncio.revisada', { equipo: alerta.device_id })}</p>}
        {resultadoReconocer && resultadoReconocer !== 'ok' && (
          <p role="alert" className="mt-2 text-meta text-critical">
            {t(resultadoReconocer === 'conflicto' ? 'alertas.conflictoEstado' : resultadoReconocer === 'prohibido' ? 'alertas.soloFarmaceutico' : 'alertas.errorRevisar', { equipo: alerta.device_id })}
          </p>
        )}
        {mostrarAccion ? (
          <Pestanas
            className="mt-4 -mx-1"
            idBase={idBase}
            etiqueta={t('alertas.panel.secciones')}
            valor={pestana}
            onCambiar={cambiarPestana}
            pestanas={[
              { valor: 'accion', etiqueta: t('alertas.accionCorrectiva') },
              { valor: 'cronologia', etiqueta: t('alertas.panel.tabCronologia') },
            ]}
          />
        ) : (
          <h3 ref={tituloCronologia} data-foco-cronologia tabIndex={-1} className="mt-4 border-b border-border pb-3 text-title text-foreground focus-visible:outline-none">
            {t('alertas.cicloAtencion')}
          </h3>
        )}
      </SidePanelHeader>
      {mostrarAccion ? (
        <PanelPestana idBase={idBase} valor={pestana} direccion={direccion} className="flex min-h-0 flex-1 flex-col">
          {pestana === 'accion' ? (
            <FormularioAccionCorrectiva
              borrador={borrador}
              onBorrador={actualizarBorrador}
              onGuardar={guardar}
              onCancelar={() => {
                borradores.delete(alerta.id)
                onCerrar()
              }}
              onRegistrada={alRegistrar}
              onVerCronologia={() => cambiarPestana('cronologia')}
            />
          ) : (
            cronologia
          )}
        </PanelPestana>
      ) : (
        cronologia
      )}
    </>
  )
}

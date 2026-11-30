import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CAPACIDAD_BUFFER_LITTLEFS } from '@/domain/entities/Dispositivo'
import { Button } from '../../../components/ui/button'
import {
  SidePanel,
  SidePanelBody,
  SidePanelContent,
  SidePanelDescription,
  SidePanelHeader,
  SidePanelTitle,
} from '../../../components/ui/side-panel'
import { Dato, MensajeFormulario, type Mensaje } from '../compartido'
import { useFlota } from '../contextoFlota'

type EscenarioIoT = 'sin_datos' | 'buffer_pendiente' | 'buffer_lleno' | 'falla_sensor' | 'recuperar'

const ESCENARIOS: ReadonlyArray<readonly [EscenarioIoT, string]> = [
  ['sin_datos', 'dispositivos.escenarioSinDatos'],
  ['buffer_pendiente', 'dispositivos.escenarioBuffer'],
  ['buffer_lleno', 'dispositivos.escenarioPerdida'],
  ['falla_sensor', 'dispositivos.escenarioSensor'],
  ['recuperar', 'dispositivos.escenarioRecuperacion'],
]

/** Solo MODO_DEMO: los mismos 5 escenarios locales de siempre. */
export function PanelSimuladorIoT({ deviceId, alCerrar }: { deviceId: string | null; alCerrar: () => void }) {
  const { t } = useTranslation()
  const { dispositivos, simularEscenario } = useFlota()
  const [enviando, setEnviando] = useState(false)
  const [mensaje, setMensaje] = useState<Mensaje>(null)
  const dispositivo = dispositivos.find((d) => d.id === deviceId) ?? null

  const ejecutar = async (escenario: EscenarioIoT) => {
    if (!deviceId) return
    setEnviando(true)
    setMensaje(null)
    const resultado = await simularEscenario(deviceId, escenario)
    setEnviando(false)
    setMensaje({ tipo: resultado ? 'ok' : 'error', texto: t(resultado ? 'dispositivos.escenarioAplicado' : 'comunes.error') })
  }

  return (
    <SidePanel
      open={deviceId !== null}
      onOpenChange={(abierto) => {
        if (!abierto) {
          setMensaje(null)
          alCerrar()
        }
      }}
    >
      <SidePanelContent>
        <SidePanelHeader>
          <SidePanelTitle>{t('dispositivos.probarIoT')}</SidePanelTitle>
          <SidePanelDescription>{t('dispositivos.simulacionSoloDemo', { id: deviceId ?? '' })}</SidePanelDescription>
        </SidePanelHeader>
        <SidePanelBody className="space-y-4">
          <div className="grid gap-2">
            {ESCENARIOS.map(([escenario, clave]) => (
              <Button
                key={escenario}
                variant="secondary"
                className="h-auto min-h-11 w-full min-w-0 justify-start px-3 py-2 text-left whitespace-normal sm:h-auto"
                disabled={enviando}
                onClick={() => void ejecutar(escenario)}
              >
                {t(clave)}
              </Button>
            ))}
          </div>
          <MensajeFormulario mensaje={mensaje} />
          {dispositivo && (
            <section aria-labelledby="simulador-estado" className="rounded-(--radius-field) border border-border px-3 py-1">
              <h3 id="simulador-estado" className="pt-2 text-meta font-medium text-muted">{t('dispositivos.simulador.estadoActual')}</h3>
              <dl className="grid grid-cols-2 gap-x-4">
                <Dato etiqueta={t('dispositivos.estado')}>
                  {dispositivo.estado_operativo ? t(`dispositivos.estadoOperativo.${dispositivo.estado_operativo}`) : '—'}
                </Dato>
                <Dato etiqueta={t('dispositivos.bufferLocal')}>
                  <span className="nums">
                    {dispositivo.buffer_littlefs?.pendientes ?? 0} / {dispositivo.buffer_littlefs?.limite ?? CAPACIDAD_BUFFER_LITTLEFS}
                  </span>
                </Dato>
              </dl>
            </section>
          )}
        </SidePanelBody>
      </SidePanelContent>
    </SidePanel>
  )
}

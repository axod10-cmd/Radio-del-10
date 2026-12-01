import React, { useState } from 'react'
import { Download, Smartphone, Share, PlusSquare, Monitor, CheckCircle2 } from 'lucide-react'
import { usePWAInstall } from '../../hooks/usePWAInstall'
import { Modal } from '../ui/Modal'
import { Button } from '../ui/Button'

export interface InstallAppButtonProps {
  variant?: 'header' | 'icon' | 'hero' | 'mobileDrawer'
  onAfterClick?: () => void
}

export const InstallAppButton: React.FC<InstallAppButtonProps> = ({
  variant = 'header',
  onAfterClick,
}) => {
  const { canPromptNatively, isInstalled, isIOS, promptInstall } = usePWAInstall()
  const [isHelpOpen, setIsHelpOpen] = useState(false)

  if (isInstalled) {
    return null
  }

  const handleClick = async () => {
    const result = await promptInstall()
    if (result === 'manual') {
      setIsHelpOpen(true)
    } else if (onAfterClick) {
      onAfterClick()
    }
  }

  return (
    <>
      {variant === 'icon' && (
        <button
          type="button"
          onClick={handleClick}
          title="Descargar App para escuchar"
          aria-label="Descargar App para escuchar"
          className="flex items-center gap-1.5 px-2.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-sm shadow-indigo-500/20 transition-all active:scale-95"
        >
          <Download className="w-4 h-4" />
          <span className="text-[11px]">App</span>
        </button>
      )}

      {variant === 'header' && (
        <button
          type="button"
          onClick={handleClick}
          title="Instalar Radio Escolar en tu dispositivo"
          className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm shadow-emerald-600/20 transition-all active:scale-95"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Descargar App</span>
        </button>
      )}

      {variant === 'hero' && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={handleClick}
          icon={<Download className="w-4 h-4" />}
          className="bg-emerald-500 hover:bg-emerald-400 text-white border-0 font-bold shadow-lg shadow-emerald-950/30"
        >
          Descargar App para Escuchar
        </Button>
      )}

      {variant === 'mobileDrawer' && (
        <button
          type="button"
          onClick={handleClick}
          className="flex items-center justify-center gap-2 w-full py-2.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm transition-colors"
        >
          <Download className="w-4 h-4" />
          <span>Descargar App en este Dispositivo</span>
        </button>
      )}

      <Modal
        isOpen={isHelpOpen}
        onClose={() => setIsHelpOpen(false)}
        title="Instalar App de Radio Escolar"
        size="md"
      >
        <div className="space-y-4 text-xs text-slate-600 dark:text-slate-300">
          <div className="flex items-center gap-3 p-3 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200/60 dark:border-indigo-900/40">
            <img
              src="/icons/icon-192.png"
              alt="Radio Escolar"
              className="w-12 h-12 rounded-xl shadow-md shrink-0"
            />
            <div>
              <strong className="block text-sm text-slate-900 dark:text-white">
                Radio Escolar — Colegio N.º 10
              </strong>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Instalala como app en tu celular o compu para escuchar la radio en vivo con un toque.
              </span>
            </div>
          </div>

          {canPromptNatively ? (
            <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-center space-y-3">
              <CheckCircle2 className="w-7 h-7 text-emerald-500 mx-auto" />
              <p className="font-semibold text-emerald-800 dark:text-emerald-200">
                Tu dispositivo permite instalación directa en un clic.
              </p>
              <Button
                type="button"
                variant="primary"
                onClick={handleClick}
                icon={<Download className="w-4 h-4" />}
              >
                Instalar Ahora
              </Button>
            </div>
          ) : isIOS ? (
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-white text-sm">
                <Smartphone className="w-4 h-4 text-indigo-500" />
                <span>En iPhone / iPad (Safari):</span>
              </div>
              <ol className="space-y-2 list-decimal pl-4">
                <li className="flex items-center gap-1.5">
                  <span>Tocá el botón</span>
                  <strong className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-700 text-slate-900 dark:text-white">
                    <Share className="w-3.5 h-3.5" /> Compartir
                  </strong>
                  <span>en la barra de Safari.</span>
                </li>
                <li className="flex items-center gap-1.5">
                  <span>Elegí</span>
                  <strong className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-700 text-slate-900 dark:text-white">
                    <PlusSquare className="w-3.5 h-3.5" /> Agregar a inicio
                  </strong>
                  <span>y confirmá.</span>
                </li>
              </ol>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 space-y-1.5">
                <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-white">
                  <Smartphone className="w-4 h-4 text-emerald-500" />
                  <span>En celular Android (Chrome / Edge):</span>
                </div>
                <p>
                  Abrí el menú del navegador (los tres puntos <strong>⋮</strong> arriba a la derecha) y tocá{' '}
                  <strong>“Instalar aplicación”</strong> o <strong>“Agregar a la pantalla principal”</strong>.
                </p>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 space-y-1.5">
                <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-white">
                  <Monitor className="w-4 h-4 text-indigo-500" />
                  <span>En computadora (Chrome / Edge):</span>
                </div>
                <p>
                  Hacé clic en el ícono de instalar que aparece a la derecha de la barra de direcciones (o abrí el menú del navegador → <strong>Guardar y compartir / Aplicaciones → Instalar Radio Escolar</strong>).
                </p>
              </div>
            </div>
          )}

          <div className="flex justify-end pt-1">
            <Button type="button" variant="secondary" size="sm" onClick={() => setIsHelpOpen(false)}>
              Entendido
            </Button>
          </div>
        </div>
      </Modal>
    </>
  )
}

import React, { useState } from 'react';
import { ArrowLeft, Download, Share } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ compact = false }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className={`inline-flex items-center justify-center gap-2 rounded-xl bg-[#0284C7] text-white font-semibold hover:bg-sky-700 active:scale-[0.98] transition whitespace-nowrap shrink-0 min-h-[48px] ${
          compact ? 'px-3 text-xs' : 'px-4 text-sm w-full'
        }`}
      >
        <Download className="w-4 h-4 shrink-0" />
        <span>Instalar app</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className={`inline-flex items-center justify-center gap-2 rounded-xl border border-[#E2E8F0] bg-white text-[#0F172A] font-semibold hover:bg-slate-50 active:scale-[0.98] transition whitespace-nowrap shrink-0 min-h-[48px] ${
            compact ? 'px-3 text-xs' : 'px-4 text-sm w-full'
          }`}
        >
          <Share className="w-4 h-4 shrink-0 text-[#0284C7]" />
          <span>Instalar en iPhone</span>
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50">
            <div className="w-full max-w-[430px] rounded-t-3xl bg-white p-5 border-t border-[#E2E8F0] pb-safe">
              <div className="w-10 h-1.5 bg-[#E2E8F0] rounded-full mx-auto mb-3" />
              <div className="flex items-center justify-between mb-3">
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  className="min-h-[48px] px-2 -ml-2 rounded-xl inline-flex items-center gap-1.5 text-sm font-semibold text-[#0284C7]"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Volver</span>
                </button>
                <h3 className="text-base font-bold text-[#0F172A]">Instalar en iOS</h3>
                <div className="w-12" />
              </div>
              <ol className="space-y-3 text-sm text-[#64748B] list-decimal pl-5">
                <li>
                  Pulsa el botón <strong className="text-[#0F172A]">Compartir</strong> en la barra
                  inferior de Safari.
                </li>
                <li>
                  Desliza hacia abajo y toca{' '}
                  <strong className="text-[#0F172A]">Añadir a pantalla de inicio</strong>.
                </li>
                <li>
                  Pulsa <strong className="text-[#0F172A]">Añadir</strong> arriba a la derecha.
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-5 w-full min-h-[48px] rounded-xl bg-[#0284C7] text-white text-sm font-semibold"
              >
                Entendido
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-20 left-1/2 -translate-x-1/2 w-[calc(100%-2rem)] max-w-[398px] z-50 flex items-center justify-center rounded-xl bg-[#D97706] px-4 py-3 text-xs font-semibold text-white"
    >
      <span>Sin conexión — Mostrando datos en caché</span>
    </div>
  );
};

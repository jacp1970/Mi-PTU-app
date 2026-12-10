import React, { useEffect, useState } from 'react';
import { ArrowLeft, Download, Loader2 } from 'lucide-react';
import { authFetch } from '../lib/supabase';
import type { Patient } from '../types/ptu';

interface HealthCardViewerModalProps {
  patient: Patient;
  onClose: () => void;
}

export const HealthCardViewerModal: React.FC<HealthCardViewerModalProps> = ({
  patient,
  onClose,
}) => {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [mime, setMime] = useState<string>(patient.healthCardMime || '');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;

    const loadFile = async () => {
      try {
        setLoading(true);
        const res = await authFetch(`/api/patients/${patient.id}/health-card`);
        if (!res.ok) {
          throw new Error('No se pudo cargar la tarjeta sanitaria.');
        }
        const blob = await res.blob();
        if (!active) return;
        createdUrl = URL.createObjectURL(blob);
        setBlobUrl(createdUrl);
        setMime(blob.type || patient.healthCardMime || '');
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : 'Error al abrir la tarjeta.');
        }
      } finally {
        if (active) setLoading(false);
      }
    };

    void loadFile();

    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [patient.id, patient.healthCardMime]);

  return (
    <div className="fixed inset-0 z-50 flex justify-center bg-slate-900/60">
      <div className="w-full max-w-[430px] min-h-[100dvh] bg-[#0F172A] text-white flex flex-col">
        <div className="flex items-center justify-between px-4 h-14 border-b border-slate-800 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[48px] px-2 -ml-2 rounded-xl inline-flex items-center gap-1.5 text-sm font-semibold text-white"
          >
            <ArrowLeft className="w-5 h-5" />
            <span>Volver</span>
          </button>

          <div className="min-w-0 text-center px-2">
            <h3 className="text-sm font-bold truncate">{patient.name}</h3>
            {patient.cipCode && (
              <p className="text-[11px] text-slate-300 font-mono-code tabular-nums">
                {patient.cipCode}
              </p>
            )}
          </div>

          {blobUrl ? (
            <a
              href={blobUrl}
              download={patient.healthCardFilename || `tarjeta-${patient.name}`}
              className="min-h-[48px] px-3 rounded-xl bg-slate-800 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Download className="w-4 h-4" />
              <span>Guardar</span>
            </a>
          ) : (
            <div className="w-16" />
          )}
        </div>

        <div className="flex-1 flex items-center justify-center p-4 overflow-auto">
          {loading && (
            <div className="flex flex-col items-center gap-3 text-slate-300">
              <Loader2 className="w-8 h-8 animate-spin text-[#0284C7]" />
              <span className="text-sm">Cargando tarjeta sanitaria...</span>
            </div>
          )}
          {error && <p className="text-sm text-red-300">{error}</p>}
          {!loading &&
            !error &&
            blobUrl &&
            (mime === 'application/pdf' ? (
              <iframe
                src={blobUrl}
                title={`Tarjeta sanitaria PDF de ${patient.name}`}
                className="w-full h-[80dvh] rounded-xl bg-white"
              />
            ) : (
              <img
                src={blobUrl}
                alt={`Tarjeta sanitaria de ${patient.name}`}
                className="max-w-full max-h-[82dvh] object-contain rounded-xl"
              />
            ))}
        </div>
      </div>
    </div>
  );
};

import React, { useState } from 'react';
import { ArrowLeft, Calendar, CalendarClock, Loader2, PackagePlus, QrCode } from 'lucide-react';
import { parseLocalDateOnly } from '../lib/ptuExpiry';
import { authFetch } from '../lib/supabase';
import type { Medication } from '../types/ptu';
import { BarcodeScannerModal } from './BarcodeScannerModal';

interface AddBoxModalProps {
  medication: Medication;
  initialBatchCode?: string;
  initialExpiryDate?: string;
  initialUnitsOverride?: number;
  fromPharmacy?: boolean;
  onSaved: () => void;
  onClose: () => void;
}

function getInitialNextPickupDate(medication: Medication, fromPharmacy: boolean): string {
  const existing = medication.nextPickupDate?.trim() || '';
  if (!existing) return '';
  if (!fromPharmacy) return existing;

  // When marking a medication as picked up in Pharmacy, clear an already-due/past date
  // so it doesn't stay stuck in the pharmacy list unless a new official date is entered.
  const parsed = parseLocalDateOnly(existing);
  if (!parsed) return '';
  const now = new Date();
  const todayLocal = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return parsed.getTime() > todayLocal.getTime() ? existing : '';
}

export const AddBoxModal: React.FC<AddBoxModalProps> = ({
  medication,
  initialBatchCode = '',
  initialExpiryDate = '',
  initialUnitsOverride,
  fromPharmacy = false,
  onSaved,
  onClose,
}) => {
  const [batchCode, setBatchCode] = useState(initialBatchCode);
  const [expiryDate, setExpiryDate] = useState(initialExpiryDate);
  const [initialUnits, setInitialUnits] = useState(
    String(initialUnitsOverride || medication.unitsPerBox || 30),
  );
  const [nextPickupDate, setNextPickupDate] = useState(() =>
    getInitialNextPickupDate(medication, fromPharmacy),
  );
  const [showScanner, setShowScanner] = useState(false);
  const [scanFeedback, setScanFeedback] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!expiryDate) {
      setError('La fecha de caducidad es obligatoria para registrar cada caja.');
      return;
    }
    const unitsNum = Number(initialUnits);
    if (!Number.isFinite(unitsNum) || unitsNum <= 0) {
      setError('Introduce un número válido de unidades.');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const res = await authFetch(`/api/medications/${medication.id}/boxes`, {
        method: 'POST',
        body: JSON.stringify({
          batchCode:
            batchCode.trim() ||
            `LOTE-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}`,
          expiryDate,
          initialUnits: unitsNum,
          nextPickupDate: nextPickupDate.trim() || null,
        }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || 'No se pudo añadir la caja.');
      }
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al guardar la caja.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50">
        <div className="w-full max-w-[430px] rounded-t-3xl bg-white border-t border-[#E2E8F0] max-h-[92dvh] flex flex-col overflow-hidden pb-safe">
          <div className="w-10 h-1.5 bg-[#E2E8F0] rounded-full mx-auto mt-3 shrink-0" />

          <div className="flex items-center justify-between px-4 py-2 border-b border-[#E2E8F0] shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[48px] px-2 -ml-2 rounded-xl inline-flex items-center gap-1.5 text-sm font-semibold text-[#0284C7]"
            >
              <ArrowLeft className="w-5 h-5" />
              <span>Volver</span>
            </button>
            <h3 className="text-base font-bold text-[#0F172A] truncate">
              {fromPharmacy ? 'Recogido en farmacia' : 'Añadir caja'}
            </h3>
            <div className="w-14" />
          </div>

          <form onSubmit={handleSubmit} className="p-4 space-y-4 overflow-y-auto">
            <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] px-3.5 py-2.5">
              <p className="text-xs text-[#64748B]">Medicamento</p>
              <p className="text-sm font-bold text-[#0F172A] truncate">{medication.name}</p>
            </div>

            <button
              type="button"
              onClick={() => setShowScanner(true)}
              className="w-full min-h-[48px] rounded-xl border border-[#0D9488] bg-[#F0FDFA] text-[#0D9488] text-sm font-semibold inline-flex items-center justify-center gap-2 transition"
            >
              <QrCode className="w-4 h-4" />
              <span>Escanear QR, DataMatrix o código de barras</span>
            </button>

            {scanFeedback && (
              <p className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2 text-xs font-semibold text-[#15803D]">
                {scanFeedback}
              </p>
            )}

            <div>
              <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                Fecha de caducidad (obligatoria) *
              </label>
              <div className="relative">
                <Calendar className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="date"
                  required
                  value={expiryDate}
                  onChange={(e) => setExpiryDate(e.target.value)}
                  className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] pl-10 pr-3.5 text-sm tabular-nums text-[#0F172A] focus:bg-white focus:border-[#0284C7] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                Unidades de la caja *
              </label>
              <input
                type="number"
                min="0.5"
                step="0.5"
                required
                value={initialUnits}
                onChange={(e) => setInitialUnits(e.target.value)}
                className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 text-sm tabular-nums text-[#0F172A] focus:bg-white focus:border-[#0284C7] focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                Código / Lote (opcional)
              </label>
              <input
                type="text"
                value={batchCode}
                onChange={(e) => setBatchCode(e.target.value)}
                placeholder="Ej. L2409A"
                className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 text-sm font-mono-code text-[#0F172A] focus:bg-white focus:border-[#0284C7] focus:outline-none"
              />
            </div>

            <div className="rounded-2xl bg-[#F0F9FF] border border-[#BAE6FD] p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-bold text-[#0F172A] inline-flex items-center gap-1.5">
                  <CalendarClock className="w-4 h-4 text-[#0284C7] shrink-0" />
                  <span>Nueva fecha disponible en farmacia</span>
                </label>
                {nextPickupDate && (
                  <button
                    type="button"
                    onClick={() => setNextPickupDate('')}
                    className="text-xs font-bold text-[#64748B] hover:text-[#DC2626] px-1 shrink-0"
                  >
                    Quitar
                  </button>
                )}
              </div>
              <input
                type="date"
                value={nextPickupDate}
                onChange={(e) => setNextPickupDate(e.target.value)}
                className="w-full min-h-[46px] rounded-xl border border-[#BAE6FD] bg-white px-3 text-sm tabular-nums text-[#0F172A] focus:border-[#0284C7] focus:outline-none"
              />
              <p className="text-[11px] text-[#64748B] leading-snug">
                Opcional. Anota la próxima fecha oficial si te la han indicado en la farmacia o
                déjalo vacío.
              </p>
            </div>

            {error && (
              <p className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-medium text-[#DC2626]">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={saving}
              className="w-full min-h-[52px] rounded-xl bg-[#0D9488] text-white text-sm font-bold hover:bg-teal-700 disabled:opacity-60 inline-flex items-center justify-center gap-2"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <PackagePlus className="w-4 h-4" />
              )}
              <span>Guardar caja (+{initialUnits || 0} uds)</span>
            </button>
          </form>
        </div>
      </div>

      {showScanner && (
        <BarcodeScannerModal
          title="Escanear QR o código de barras"
          subtitle="Lee código de barras (EAN-13), QR o DataMatrix para rellenar lote, caducidad y unidades"
          lookupCima={true}
          onClose={() => setShowScanner(false)}
          onResult={({ parsed, cima }) => {
            const parts: string[] = [];
            if (parsed.batchCode) {
              setBatchCode(parsed.batchCode);
              parts.push(`lote ${parsed.batchCode}`);
            }
            if (parsed.expiryDate) {
              setExpiryDate(parsed.expiryDate);
              parts.push(`caducidad ${parsed.expiryDate}`);
            }
            if (cima?.unitsPerBox) {
              setInitialUnits(String(cima.unitsPerBox));
              parts.push(`${cima.unitsPerBox} uds`);
            }
            if (parts.length > 0) {
              setScanFeedback(`Código leído: ${parts.join(' · ')}.`);
            } else if (parsed.cnCode) {
              setScanFeedback(
                `Código Nacional ${parsed.cnCode} leído. Revisa la caducidad y guarda la caja.`,
              );
            } else {
              setScanFeedback(
                'Código leído. Completa la fecha de caducidad si no venía incluida en el código.',
              );
            }
            setShowScanner(false);
          }}
        />
      )}
    </>
  );
};

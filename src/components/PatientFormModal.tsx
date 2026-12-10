import React, { useRef, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  CheckCircle2,
  FileUp,
  Loader2,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { authFetch } from '../lib/supabase';
import {
  compressFileIfImage,
  tryDetectBarcodeFromImageFile,
} from '../lib/imageCompress';
import type { Patient } from '../types/ptu';
import { BarcodeDisplay } from './BarcodeDisplay';

interface PatientFormModalProps {
  familyGroupId: string;
  patient?: Patient | null;
  onSaved: (patientId?: string) => void;
  onClose: () => void;
}

interface ExtractedHealthCardResponse {
  cipCode?: string;
  name?: string;
  birthDate?: string;
  notes?: string;
  error?: string;
}

export const PatientFormModal: React.FC<PatientFormModalProps> = ({
  familyGroupId,
  patient,
  onSaved,
  onClose,
}) => {
  const isEditing = !!patient;
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [name, setName] = useState(patient?.name ?? '');
  const [birthDate, setBirthDate] = useState(patient?.birthDate ?? '');
  const [cipCode, setCipCode] = useState(patient?.cipCode ?? '');
  const [notes, setNotes] = useState(patient?.notes ?? '');

  const [analyzingCard, setAnalyzingCard] = useState(false);
  const [extractionSuccess, setExtractionSuccess] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleAnalyzeCardFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const rawFile = e.target.files?.[0];
    e.target.value = '';
    if (!rawFile) return;

    setAnalyzingCard(true);
    setError(null);
    setExtractionSuccess(null);

    try {
      const [processed, localBarcode] = await Promise.all([
        compressFileIfImage(rawFile),
        tryDetectBarcodeFromImageFile(rawFile),
      ]);

      let data: ExtractedHealthCardResponse = {};
      let serverError: string | null = null;

      try {
        const formData = new FormData();
        formData.append('file', processed);

        const res = await authFetch('/api/health-card/extract', {
          method: 'POST',
          body: formData,
        });

        data = (await res.json().catch(() => ({}))) as ExtractedHealthCardResponse;
        if (!res.ok) {
          serverError =
            res.status === 413
              ? 'El archivo supera el tamaño máximo permitido (4 MB). Prueba con una foto o un PDF más ligero.'
              : data.error || 'No se pudieron extraer todos los datos de la tarjeta.';
        }
      } catch (err) {
        serverError =
          err instanceof Error ? err.message : 'Error de conexión al analizar la tarjeta.';
      }

      let extractedCount = 0;
      const resolvedCip = (data.cipCode?.trim() || localBarcode || '').toUpperCase();

      if (resolvedCip) {
        setCipCode(resolvedCip);
        extractedCount++;
      }
      if (data.name && data.name.trim()) {
        setName(data.name.trim());
        extractedCount++;
      }
      if (data.birthDate && data.birthDate.trim()) {
        setBirthDate(data.birthDate.trim());
        extractedCount++;
      }
      if (data.notes && data.notes.trim()) {
        setNotes((prev) => (prev.trim() ? prev : data.notes!.trim()));
        extractedCount++;
      }

      if (extractedCount === 0) {
        setError(
          serverError ||
            'No se detectó ningún número de tarjeta ni nombre en el archivo. Prueba con una foto más enfocada.',
        );
      } else {
        setExtractionSuccess(
          'Datos extraídos y código de barras generado automáticamente. La foto o PDF no se almacena.',
        );
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Error al analizar la tarjeta sanitaria.',
      );
    } finally {
      setAnalyzingCard(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('El nombre o alias del paciente es obligatorio.');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      let targetPatientId = patient?.id;

      if (isEditing && patient) {
        const res = await authFetch(`/api/patients/${patient.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: name.trim(),
            birthDate: birthDate || null,
            cipCode: cipCode.trim().toUpperCase() || null,
            notes: notes.trim() || null,
          }),
        });
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(data.error || 'No se pudo actualizar el paciente.');
        }
        // Ensure no old health card image remains stored in database
        if (patient.healthCardUrl) {
          await authFetch(`/api/patients/${patient.id}/health-card`, {
            method: 'DELETE',
          }).catch(() => {});
        }
      } else {
        const res = await authFetch(`/api/groups/${familyGroupId}/patients`, {
          method: 'POST',
          body: JSON.stringify({
            name: name.trim(),
            birthDate: birthDate || null,
            cipCode: cipCode.trim().toUpperCase() || null,
            notes: notes.trim() || null,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          patient?: Patient;
          error?: string;
        };
        if (!res.ok || !data.patient) {
          throw new Error(data.error || 'No se pudo crear el paciente.');
        }
        targetPatientId = data.patient.id;
      }

      onSaved(targetPatientId);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al guardar.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!patient) return;
    setDeleting(true);
    try {
      const res = await authFetch(`/api/patients/${patient.id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('No se pudo eliminar el perfil.');
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al eliminar.');
      setDeleting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50">
      <div className="w-full max-w-[430px] rounded-t-3xl bg-white border-t border-[#E2E8F0] max-h-[94dvh] flex flex-col overflow-hidden pb-safe">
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
            {isEditing ? 'Editar paciente' : 'Nuevo paciente'}
          </h3>
          <div className="w-14" />
        </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-4 overflow-y-auto">
          {/* Auto-extract from Health Card Photo or PDF (Stateless: does not store file) */}
          <div className="rounded-2xl bg-[#F0F9FF] border border-[#BAE6FD] p-3.5 space-y-3">
            <div>
              <p className="text-xs font-extrabold text-[#0284C7]">
                Autorellenar desde tarjeta sanitaria
              </p>
              <p className="text-xs text-[#64748B] mt-0.5 leading-relaxed">
                Saca una foto o sube el PDF de la tarjeta para extraer el número CIP, nombre y
                generar el código de barras automáticamente.
              </p>
            </div>

            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={handleAnalyzeCardFile}
              className="hidden"
            />
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,application/pdf"
              onChange={handleAnalyzeCardFile}
              className="hidden"
            />

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={analyzingCard}
                onClick={() => cameraInputRef.current?.click()}
                className="min-h-[48px] px-3 rounded-xl bg-[#0284C7] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-60 active:scale-[0.98] transition"
              >
                <Camera className="w-4 h-4 shrink-0" />
                <span>Sacar foto</span>
              </button>
              <button
                type="button"
                disabled={analyzingCard}
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[48px] px-3 rounded-xl border border-[#0284C7] bg-white text-[#0284C7] text-xs font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-60 active:scale-[0.98] transition"
              >
                <FileUp className="w-4 h-4 shrink-0" />
                <span>Subir PDF / foto</span>
              </button>
            </div>

            {analyzingCard && (
              <div className="rounded-xl bg-white border border-[#BAE6FD] px-3 py-2.5 flex items-center gap-2.5 text-xs font-bold text-[#0284C7]">
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                <span>Analizando tarjeta y extrayendo datos...</span>
              </div>
            )}

            {extractionSuccess && (
              <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2 flex items-start gap-2 text-xs font-semibold text-[#16A34A]">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{extractionSuccess}</span>
              </div>
            )}

            <div className="flex items-center gap-1.5 text-[11px] text-[#64748B]">
              <ShieldCheck className="w-3.5 h-3.5 text-[#0D9488] shrink-0" />
              <span>Por privacidad, la foto o PDF no se guarda en ningún servidor.</span>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
              Código CIP / TSI (Número de tarjeta sanitaria)
            </label>
            <input
              type="text"
              value={cipCode}
              onChange={(e) => setCipCode(e.target.value.toUpperCase().replace(/\s+/g, ''))}
              placeholder="Ej. BBBB1234567890"
              className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 text-sm font-mono-code font-bold text-[#0F172A] focus:bg-white focus:border-[#0284C7] focus:outline-none"
            />
          </div>

          {/* Live Automatic Barcode Preview as soon as CIP code is filled */}
          {cipCode.trim().length > 0 && (
            <BarcodeDisplay
              value={cipCode.trim()}
              label="Código de barras listo para usar en la farmacia"
            />
          )}

          <div>
            <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
              Nombre o alias del paciente *
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ej. Abuela Carmen"
              className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 text-sm text-[#0F172A] focus:bg-white focus:border-[#0284C7] focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
              Fecha de nacimiento (opcional)
            </label>
            <input
              type="date"
              value={birthDate}
              onChange={(e) => setBirthDate(e.target.value)}
              className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 text-sm tabular-nums text-[#0F172A] focus:bg-white focus:border-[#0284C7] focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
              Notas de tarjeta (servicio de salud, centro, médico)
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Ej. SERMAS · Centro de Salud Goya · Dra. Martínez"
              className="w-full rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-sm text-[#0F172A] focus:bg-white focus:border-[#0284C7] focus:outline-none resize-none"
            />
          </div>

          {error && (
            <p className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-medium text-[#DC2626]">
              {error}
            </p>
          )}

          <div className="space-y-2.5 pt-2">
            <button
              type="submit"
              disabled={saving || analyzingCard}
              className="w-full min-h-[52px] rounded-xl bg-[#0284C7] text-white text-sm font-bold hover:bg-sky-700 disabled:opacity-60 inline-flex items-center justify-center gap-2"
            >
              {saving && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{isEditing ? 'Guardar paciente' : 'Crear paciente'}</span>
            </button>

            {isEditing && (
              confirmDelete ? (
                <div className="rounded-2xl border border-red-200 bg-red-50 p-3.5 space-y-2.5">
                  <p className="text-xs font-bold text-[#DC2626] text-center">
                    ¿Seguro que quieres eliminar a «{patient?.name}» y todos sus medicamentos?
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="flex-1 min-h-[48px] rounded-xl border border-[#E2E8F0] bg-white text-[#0F172A] text-xs font-bold"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      onClick={handleDelete}
                      disabled={deleting}
                      className="flex-1 min-h-[48px] rounded-xl bg-[#DC2626] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
                    >
                      {deleting ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Trash2 className="w-4 h-4" />
                      )}
                      <span>Sí, eliminar</span>
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  disabled={deleting}
                  className="w-full min-h-[48px] rounded-xl border border-red-200 bg-red-50 text-[#DC2626] text-sm font-semibold inline-flex items-center justify-center gap-1.5"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Eliminar paciente</span>
                </button>
              )
            )}
          </div>
        </form>
      </div>
    </div>
  );
};

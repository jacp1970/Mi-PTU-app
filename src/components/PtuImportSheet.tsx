import React, { useRef, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  Check,
  Clock,
  FileUp,
  Loader2,
  Plus,
  Trash2,
} from 'lucide-react';
import { authFetch } from '../lib/supabase';
import { compressFileIfImage } from '../lib/imageCompress';
import type { ExtractedPtuMedication, Patient } from '../types/ptu';

interface PtuImportSheetProps {
  familyGroupId: string;
  patients: Patient[];
  initialPatientId: string;
  onSaved: (patientId?: string) => void;
  onClose: () => void;
}

export const PtuImportSheet: React.FC<PtuImportSheetProps> = ({
  familyGroupId,
  patients,
  initialPatientId,
  onSaved,
  onClose,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);

  const [targetPatientId, setTargetPatientId] = useState(
    initialPatientId || patients[0]?.id || 'NEW',
  );
  const [newPatientName, setNewPatientName] = useState('');
  const [newPatientCip, setNewPatientCip] = useState('');

  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [reviewMeds, setReviewMeds] = useState<ExtractedPtuMedication[] | null>(null);
  const [ptuHints, setPtuHints] = useState<{ patientNameHint?: string; cipHint?: string } | null>(
    null,
  );
  const [savingBatch, setSavingBatch] = useState(false);

  const handlePtuFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const rawFile = e.target.files?.[0];
    e.target.value = '';
    if (!rawFile) return;

    setExtracting(true);
    setExtractError(null);

    try {
      const fileToSend = await compressFileIfImage(rawFile, 1600, 0.85);
      const formData = new FormData();
      formData.append('file', fileToSend);

      const res = await authFetch('/api/ptu/extract', {
        method: 'POST',
        body: formData,
      });

      const rawText = await res.text();
      let data: {
        patientNameHint?: string;
        cipHint?: string;
        medications?: ExtractedPtuMedication[];
        error?: string;
      } = {};
      let parsedJsonOk = false;

      if (rawText.trim()) {
        try {
          data = JSON.parse(rawText) as typeof data;
          parsedJsonOk = true;
        } catch {
          parsedJsonOk = false;
        }
      }

      if (!res.ok) {
        if (res.status === 413) {
          throw new Error(
            'El archivo supera el tamaño máximo permitido (4 MB). Sube un PDF más ligero o haz una foto de la hoja.',
          );
        }
        throw new Error(
          data.error || `El servidor devolvió un error al analizar el PTU (código ${res.status}).`,
        );
      }

      if (!parsedJsonOk) {
        throw new Error(
          'El servidor de lectura de PTU devolvió una respuesta no válida. Comprueba que las rutas /api estén activas en el despliegue.',
        );
      }

      const extractedMeds = Array.isArray(data.medications) ? data.medications : [];
      if (extractedMeds.length === 0) {
        throw new Error(
          'No se detectaron medicamentos en el documento. Prueba con una foto más nítida o el PDF original del PTU.',
        );
      }

      setPtuHints({ patientNameHint: data.patientNameHint, cipHint: data.cipHint });
      if (data.patientNameHint && !newPatientName) {
        setNewPatientName(data.patientNameHint);
      }
      if (data.cipHint && !newPatientCip) {
        setNewPatientCip(data.cipHint);
      }
      if (patients.length === 0) {
        setTargetPatientId('NEW');
      }
      setReviewMeds(extractedMeds);
    } catch (err) {
      setExtractError(err instanceof Error ? err.message : 'Error al analizar el PTU.');
    } finally {
      setExtracting(false);
    }
  };

  const updateReviewMed = (idx: number, patch: Partial<ExtractedPtuMedication>) => {
    setReviewMeds((prev) =>
      prev ? prev.map((m, i) => (i === idx ? { ...m, ...patch } : m)) : prev,
    );
  };

  const removeReviewMed = (idx: number) => {
    setReviewMeds((prev) => (prev ? prev.filter((_, i) => i !== idx) : prev));
  };

  const addBlankReviewMed = () => {
    setReviewMeds((prev) => [
      ...(prev ?? []),
      {
        name: '',
        cnCode: '',
        activeIngredient: '',
        dosePerUnit: '',
        indication: '',
        discountMode: 'auto',
        scheduleTimes: [{ time: '09:00', dose: 1 }],
        unitsPerBox: 30,
        minStock: 10,
        next_pickup_date: null,
      },
    ]);
  };

  const handleSaveReviewedPtu = async () => {
    if (!reviewMeds || reviewMeds.length === 0) return;
    const valid = reviewMeds.filter((m) => m.name.trim() !== '');
    if (valid.length === 0) {
      setExtractError('Añade al menos un medicamento con nombre.');
      return;
    }

    setSavingBatch(true);
    setExtractError(null);
    try {
      let resolvedPatientId = targetPatientId;

      if (!resolvedPatientId || resolvedPatientId === 'NEW') {
        const nameToCreate =
          newPatientName.trim() || ptuHints?.patientNameHint?.trim() || 'Paciente';
        const cipToCreate =
          newPatientCip.trim().toUpperCase() || ptuHints?.cipHint?.trim().toUpperCase() || null;

        const createRes = await authFetch(`/api/groups/${familyGroupId}/patients`, {
          method: 'POST',
          body: JSON.stringify({
            name: nameToCreate,
            cipCode: cipToCreate,
            birthDate: null,
            notes: 'Creado al importar hoja PTU',
          }),
        });
        const createData = (await createRes.json().catch(() => ({}))) as {
          patient?: Patient;
          error?: string;
        };
        if (!createRes.ok || !createData.patient) {
          throw new Error(createData.error || 'No se pudo crear el paciente para el PTU.');
        }
        resolvedPatientId = createData.patient.id;
      } else if (ptuHints?.cipHint) {
        // If selected patient does not have a CIP code yet, populate it from the PTU header
        const existingPatient = patients.find((p) => p.id === resolvedPatientId);
        if (existingPatient && !existingPatient.cipCode) {
          await authFetch(`/api/patients/${existingPatient.id}`, {
            method: 'PATCH',
            body: JSON.stringify({
              name: existingPatient.name,
              cipCode: ptuHints.cipHint.trim().toUpperCase(),
              birthDate: existingPatient.birthDate,
              notes: existingPatient.notes,
            }),
          }).catch(() => {});
        }
      }

      const res = await authFetch(`/api/patients/${resolvedPatientId}/medications/batch`, {
        method: 'POST',
        body: JSON.stringify({ medications: valid }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || 'Error al guardar el PTU.');
      }
      onSaved(resolvedPatientId);
      onClose();
    } catch (err) {
      setExtractError(err instanceof Error ? err.message : 'No se pudo guardar el PTU.');
    } finally {
      setSavingBatch(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50">
      <div className="w-full max-w-[430px] rounded-t-3xl bg-white border-t border-[#E2E8F0] max-h-[94dvh] flex flex-col overflow-hidden pb-safe">
        <div className="w-10 h-1.5 bg-[#E2E8F0] rounded-full mx-auto mt-3 shrink-0" />

        <div className="flex items-center justify-between px-4 py-2 border-b border-[#E2E8F0] shrink-0">
          <button
            type="button"
            onClick={() => {
              if (reviewMeds !== null) {
                setReviewMeds(null);
              } else {
                onClose();
              }
            }}
            className="min-h-[48px] px-2 -ml-2 rounded-xl inline-flex items-center gap-1.5 text-sm font-semibold text-[#0284C7]"
          >
            <ArrowLeft className="w-5 h-5" />
            <span>Volver</span>
          </button>
          <h3 className="text-base font-bold text-[#0F172A] truncate">
            {reviewMeds !== null ? 'Revisar PTU detectado' : 'Importar hoja PTU'}
          </h3>
          <div className="w-14" />
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="application/pdf,image/*,.pdf"
          onChange={handlePtuFile}
          className="hidden"
        />
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          onChange={handlePtuFile}
          className="hidden"
        />

        <div className="p-4 space-y-4 overflow-y-auto flex-1">
          {patients.length > 0 ? (
            <div>
              <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                Paciente destino
              </label>
              <select
                value={targetPatientId}
                onChange={(e) => setTargetPatientId(e.target.value)}
                className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 text-sm font-semibold text-[#0F172A]"
              >
                {patients.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
                <option value="NEW">+ Crear nuevo paciente desde el PTU</option>
              </select>
            </div>
          ) : null}

          {(patients.length === 0 || targetPatientId === 'NEW') && reviewMeds !== null && (
            <div className="rounded-2xl bg-[#F0F9FF] border border-[#BAE6FD] p-3.5 space-y-2.5">
              <p className="text-xs font-extrabold text-[#0284C7]">
                Datos del paciente detectados en el PTU
              </p>
              <div>
                <label className="block text-xs font-semibold text-[#0F172A] mb-1">
                  Nombre del paciente *
                </label>
                <input
                  type="text"
                  value={newPatientName}
                  onChange={(e) => setNewPatientName(e.target.value)}
                  placeholder="Ej. Abuela Carmen"
                  className="w-full min-h-[44px] rounded-xl border border-[#E2E8F0] bg-white px-3 text-sm text-[#0F172A]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#0F172A] mb-1">
                  Código CIP / TSI (opcional)
                </label>
                <input
                  type="text"
                  value={newPatientCip}
                  onChange={(e) => setNewPatientCip(e.target.value.toUpperCase())}
                  placeholder="Ej. BBBB1234567890"
                  className="w-full min-h-[44px] rounded-xl border border-[#E2E8F0] bg-white px-3 text-sm font-mono-code font-bold text-[#0F172A]"
                />
              </div>
            </div>
          )}

          {extractError && (
            <p className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-medium text-[#DC2626]">
              {extractError}
            </p>
          )}

          {reviewMeds === null ? (
            <div className="space-y-3 pt-1">
              <p className="text-sm text-[#64748B] leading-relaxed">
                Sube el PDF oficial del Plan de Tratamiento Único o toma una foto de la hoja de
                medicación. Podrás revisar y corregir cada fármaco antes de guardarlo.
              </p>

              {extracting ? (
                <div className="rounded-2xl bg-[#F8FAFC] border border-[#E2E8F0] p-8 flex flex-col items-center justify-center text-center gap-3">
                  <Loader2 className="w-8 h-8 text-[#0D9488] animate-spin" />
                  <p className="text-sm font-bold text-[#0F172A]">
                    Extrayendo medicamentos y horarios del PTU...
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => cameraInputRef.current?.click()}
                    className="w-full min-h-[52px] rounded-xl bg-[#0284C7] text-white text-sm font-bold inline-flex items-center justify-center gap-2"
                  >
                    <Camera className="w-5 h-5" />
                    <span>Hacer foto a la hoja del PTU</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="w-full min-h-[52px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A] text-sm font-bold inline-flex items-center justify-center gap-2"
                  >
                    <FileUp className="w-5 h-5 text-[#0D9488]" />
                    <span>Seleccionar archivo PDF o imagen</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold text-[#64748B]">
                  {reviewMeds.length} medicamentos extraídos
                  {ptuHints?.patientNameHint ? ` · ${ptuHints.patientNameHint}` : ''}
                </p>
                <button
                  type="button"
                  onClick={addBlankReviewMed}
                  className="min-h-[40px] px-3 rounded-xl border border-[#E2E8F0] text-xs font-bold text-[#0284C7] inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Añadir otro</span>
                </button>
              </div>

              {reviewMeds.map((med, idx) => (
                <div
                  key={idx}
                  className="rounded-2xl bg-[#F8FAFC] border border-[#E2E8F0] p-4 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-[#64748B] tabular-nums">
                      #{idx + 1}
                    </span>
                    <button
                      type="button"
                      onClick={() => removeReviewMed(idx)}
                      className="min-h-[40px] px-2 text-xs font-semibold text-[#DC2626] inline-flex items-center gap-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Quitar</span>
                    </button>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#0F172A] mb-1">
                      Nombre *
                    </label>
                    <input
                      type="text"
                      value={med.name}
                      onChange={(e) => updateReviewMed(idx, { name: e.target.value })}
                      className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-white px-3 text-sm text-[#0F172A]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#0F172A] mb-1">
                      Principio activo / Dosis
                    </label>
                    <input
                      type="text"
                      value={med.activeIngredient}
                      onChange={(e) => updateReviewMed(idx, { activeIngredient: e.target.value })}
                      className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-white px-3 text-sm text-[#0F172A]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#0F172A] mb-1">
                      Modo de descuento
                    </label>
                    <select
                      value={med.discountMode}
                      onChange={(e) =>
                        updateReviewMed(idx, {
                          discountMode: e.target.value === 'manual' ? 'manual' : 'auto',
                        })
                      }
                      className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-white px-3 text-sm text-[#0F172A]"
                    >
                      <option value="auto">Automático (PTU)</option>
                      <option value="manual">Manual</option>
                    </select>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-xs font-semibold text-[#0F172A]">
                        Disponible en farmacia desde (opcional)
                      </label>
                      {med.next_pickup_date && (
                        <button
                          type="button"
                          onClick={() => updateReviewMed(idx, { next_pickup_date: null })}
                          className="text-[11px] font-bold text-[#64748B] hover:text-[#DC2626] px-1"
                        >
                          Quitar
                        </button>
                      )}
                    </div>
                    <input
                      type="date"
                      value={med.next_pickup_date ?? ''}
                      onChange={(e) =>
                        updateReviewMed(idx, {
                          next_pickup_date: e.target.value.trim() || null,
                        })
                      }
                      className="w-full min-h-[44px] rounded-xl border border-[#E2E8F0] bg-white px-3 text-sm tabular-nums text-[#0F172A]"
                    />
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5 text-[#0284C7]" />
                        <span>Tomas diarias</span>
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          updateReviewMed(idx, {
                            scheduleTimes: [...med.scheduleTimes, { time: '21:00', dose: 1 }],
                          })
                        }
                        className="text-xs font-bold text-[#0284C7] min-h-[36px] px-1"
                      >
                        + Hora
                      </button>
                    </div>
                    <div className="space-y-2">
                      {med.scheduleTimes.map((slot, sIdx) => (
                        <div key={sIdx} className="flex items-center gap-2">
                          <input
                            type="time"
                            value={slot.time}
                            onChange={(e) => {
                              const next = med.scheduleTimes.map((s, i) =>
                                i === sIdx ? { ...s, time: e.target.value } : s,
                              );
                              updateReviewMed(idx, { scheduleTimes: next });
                            }}
                            className="flex-1 min-h-[44px] rounded-xl bg-white border border-[#E2E8F0] px-2.5 text-xs tabular-nums"
                          />
                          <input
                            type="number"
                            step="0.25"
                            min="0.25"
                            value={slot.dose}
                            onChange={(e) => {
                              const next = med.scheduleTimes.map((s, i) =>
                                i === sIdx ? { ...s, dose: Number(e.target.value) || 0.5 } : s,
                              );
                              updateReviewMed(idx, { scheduleTimes: next });
                            }}
                            className="w-20 min-h-[44px] rounded-xl bg-white border border-[#E2E8F0] px-2.5 text-xs tabular-nums"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              updateReviewMed(idx, {
                                scheduleTimes: med.scheduleTimes.filter((_, i) => i !== sIdx),
                              })
                            }
                            className="min-h-[44px] min-w-[44px] rounded-xl text-[#64748B] hover:text-[#DC2626] flex items-center justify-center"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ))}

              <button
                type="button"
                disabled={savingBatch || reviewMeds.length === 0}
                onClick={handleSaveReviewedPtu}
                className="w-full min-h-[52px] rounded-xl bg-[#0D9488] text-white text-sm font-bold inline-flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {savingBatch ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Check className="w-4 h-4" />
                )}
                <span>Confirmar y guardar ({reviewMeds.length})</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

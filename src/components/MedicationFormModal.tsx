import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Calendar, Clock, Loader2, Plus, QrCode, Search, Trash2 } from 'lucide-react';
import { authFetch } from '../lib/supabase';
import { computeLiveMedicationState } from '../lib/stockMath';
import type { CimaMedication, Medication, Patient, ScheduleTime } from '../types/ptu';
import { BarcodeScannerModal, type ScanResultPayload } from './BarcodeScannerModal';

interface MedicationFormModalProps {
  patients: Patient[];
  initialPatientId: string;
  medication?: Medication | null;
  prefill?: {
    cnCode?: string;
    name?: string;
    activeIngredient?: string;
    dosePerUnit?: string;
    indication?: string;
    unitsPerBox?: number;
    batchCode?: string;
    expiryDate?: string;
    fromScan?: boolean;
  } | null;
  onSaved: () => void;
  onClose: () => void;
}

export const MedicationFormModal: React.FC<MedicationFormModalProps> = ({
  patients,
  initialPatientId,
  medication,
  prefill,
  onSaved,
  onClose,
}) => {
  const isEditing = !!medication;
  const liveState = medication ? computeLiveMedicationState(medication) : null;

  const [targetPatientId, setTargetPatientId] = useState(
    medication?.patientId ?? (initialPatientId || patients[0]?.id || ''),
  );
  const [cnCode, setCnCode] = useState(medication?.cnCode ?? prefill?.cnCode ?? '');
  const [name, setName] = useState(medication?.name ?? prefill?.name ?? '');
  const [activeIngredient, setActiveIngredient] = useState(
    medication?.activeIngredient ?? prefill?.activeIngredient ?? '',
  );
  const [dosePerUnit, setDosePerUnit] = useState(
    medication?.dosePerUnit ?? prefill?.dosePerUnit ?? '',
  );
  const [indication, setIndication] = useState(
    medication?.indication ?? prefill?.indication ?? '',
  );
  const [discountMode, setDiscountMode] = useState<'auto' | 'manual'>(
    medication?.discountMode ?? 'auto',
  );
  const [scheduleTimes, setScheduleTimes] = useState<ScheduleTime[]>(
    medication?.scheduleTimes?.length
      ? medication.scheduleTimes
      : [{ time: '09:00', dose: 1 }],
  );
  const [minStock, setMinStock] = useState(String(medication?.minStock ?? 10));
  const [minStockType, setMinStockType] = useState<'units' | 'days'>(
    medication?.minStockType ?? 'units',
  );
  const [unitsPerBox, setUnitsPerBox] = useState(
    String(medication?.unitsPerBox ?? prefill?.unitsPerBox ?? 30),
  );
  const [nextPickupDate, setNextPickupDate] = useState(medication?.nextPickupDate ?? '');

  // Initial box fields (when creating)
  const [addInitialBox, setAddInitialBox] = useState(
    !isEditing && (!!prefill?.expiryDate || !!prefill?.fromScan),
  );
  const [boxBatchCode, setBoxBatchCode] = useState(prefill?.batchCode ?? '');
  const [boxExpiryDate, setBoxExpiryDate] = useState(prefill?.expiryDate ?? '');
  const [boxUnits, setBoxUnits] = useState(String(prefill?.unitsPerBox ?? 30));
  const [showScanner, setShowScanner] = useState(false);
  const [scanNotice, setScanNotice] = useState<string | null>(null);

  // Manual stock adjustment (when editing)
  const [adjustStockValue, setAdjustStockValue] = useState(
    liveState ? String(liveState.currentStock) : '',
  );
  const lastSyncedStockKeyRef = useRef<string>(
    medication
      ? `${medication.id}:${medication.stockBase}:${medication.boxes.length}:${medication.referenceTimestamp}`
      : '',
  );

  useEffect(() => {
    if (!medication || !liveState) return;
    const nextKey = `${medication.id}:${medication.stockBase}:${medication.boxes.length}:${medication.referenceTimestamp}`;
    if (nextKey !== lastSyncedStockKeyRef.current) {
      lastSyncedStockKeyRef.current = nextKey;
      setAdjustStockValue(String(liveState.currentStock));
    }
  }, [
    medication?.id,
    medication?.stockBase,
    medication?.boxes.length,
    medication?.referenceTimestamp,
    liveState?.currentStock,
  ]);

  // CIMA lookup state
  const [cimaLoading, setCimaLoading] = useState(false);
  const [cimaResults, setCimaResults] = useState<CimaMedication[]>([]);
  const [cimaError, setCimaError] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deletingBoxId, setDeletingBoxId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const applyCima = (c: CimaMedication) => {
    if (c.cnCode) setCnCode(c.cnCode);
    if (c.name) setName(c.name);
    if (c.activeIngredient) setActiveIngredient(c.activeIngredient);
    if (c.dosePerUnit) setDosePerUnit(c.dosePerUnit);
    if (c.indication && !indication) setIndication(c.indication);
    if (c.unitsPerBox) {
      setUnitsPerBox(String(c.unitsPerBox));
      setBoxUnits(String(c.unitsPerBox));
    }
    setCimaResults([]);
    setCimaError(null);
  };

  const handleInlineScanResult = ({ parsed, cima }: ScanResultPayload) => {
    setShowScanner(false);
    if (cima) {
      applyCima(cima);
    } else {
      if (parsed.cnCode) setCnCode(parsed.cnCode);
      if (parsed.nameHint && !name.trim()) setName(parsed.nameHint);
    }

    if (!isEditing) {
      setAddInitialBox(true);
      if (parsed.batchCode) setBoxBatchCode(parsed.batchCode);
      if (parsed.expiryDate) setBoxExpiryDate(parsed.expiryDate);
    }

    const summary: string[] = [];
    if (cima?.name) summary.push(cima.name);
    else if (parsed.cnCode) summary.push(`CN ${parsed.cnCode}`);
    if (parsed.batchCode) summary.push(`lote ${parsed.batchCode}`);
    if (parsed.expiryDate) summary.push(`cad. ${parsed.expiryDate}`);

    setScanNotice(
      summary.length > 0
        ? `Código escaneado: ${summary.join(' · ')}.`
        : 'Código escaneado. Completa los datos del medicamento y su stock.',
    );
  };

  const handleCimaLookup = async () => {
    setCimaError(null);
    setCimaResults([]);
    const cleanCn = cnCode.replace(/\D/g, '');
    if (cleanCn.length === 6) {
      setCimaLoading(true);
      try {
        const res = await authFetch(`/api/cima/${cleanCn}`);
        const data = (await res.json()) as { medication?: CimaMedication; error?: string };
        if (!res.ok || !data.medication) {
          setCimaError(data.error || 'No encontrado en CIMA.');
        } else {
          applyCima(data.medication);
        }
      } catch {
        setCimaError('Error de conexión con CIMA.');
      } finally {
        setCimaLoading(false);
      }
      return;
    }

    if (name.trim().length >= 3) {
      setCimaLoading(true);
      try {
        const res = await authFetch(`/api/cima/search?q=${encodeURIComponent(name.trim())}`);
        const data = (await res.json()) as { results?: CimaMedication[]; error?: string };
        if (!res.ok || !data.results?.length) {
          setCimaError(data.error || 'Sin resultados en CIMA para ese nombre.');
        } else {
          setCimaResults(data.results);
        }
      } catch {
        setCimaError('Error al buscar en CIMA.');
      } finally {
        setCimaLoading(false);
      }
      return;
    }

    setCimaError('Introduce un CN de 6 dígitos o al menos 3 letras del nombre.');
  };

  const applyQuickPattern = (m: number, t: number, n: number) => {
    const next: ScheduleTime[] = [];
    if (m > 0) next.push({ time: '09:00', dose: m });
    if (t > 0) next.push({ time: '14:00', dose: t });
    if (n > 0) next.push({ time: '21:00', dose: n });
    setScheduleTimes(next);
  };

  const addScheduleRow = () => {
    setScheduleTimes((prev) => [...prev, { time: '21:00', dose: 1 }]);
  };

  const updateScheduleRow = (idx: number, field: 'time' | 'dose', value: string) => {
    setScheduleTimes((prev) =>
      prev.map((row, i) =>
        i === idx
          ? {
              ...row,
              [field]: field === 'dose' ? Math.max(0.25, Number(value) || 0.5) : value,
            }
          : row,
      ),
    );
  };

  const removeScheduleRow = (idx: number) => {
    setScheduleTimes((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleDeleteBox = async (boxId: string) => {
    setDeletingBoxId(boxId);
    try {
      const res = await authFetch(`/api/boxes/${boxId}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('No se pudo eliminar la caja.');
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al eliminar caja.');
    } finally {
      setDeletingBoxId(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetPatientId) {
      setError('Selecciona un paciente.');
      return;
    }
    if (!name.trim()) {
      setError('El nombre del medicamento es obligatorio.');
      return;
    }
    if (!isEditing && addInitialBox && !boxExpiryDate) {
      setError('La fecha de caducidad es obligatoria para la caja inicial.');
      return;
    }

    setSaving(true);
    setError(null);

    try {
      const payload: Record<string, unknown> = {
        cnCode: cnCode.replace(/\D/g, '').slice(0, 6) || null,
        name: name.trim(),
        activeIngredient: activeIngredient.trim() || null,
        dosePerUnit: dosePerUnit.trim() || null,
        indication: indication.trim() || null,
        discountMode,
        scheduleTimes: scheduleTimes.filter((s) => s.time.trim() !== ''),
        minStock: Math.max(0, Number(minStock) || 0),
        minStockType,
        unitsPerBox: Math.max(1, Number(unitsPerBox) || 30),
        nextPickupDate: nextPickupDate.trim() || null,
      };

      if (!isEditing && addInitialBox) {
        payload.initialBox = {
          batchCode: boxBatchCode.trim() || 'LOTE-1',
          expiryDate: boxExpiryDate,
          initialUnits: Math.max(0.5, Number(boxUnits) || Number(unitsPerBox) || 30),
        };
      }

      if (isEditing && liveState) {
        const parsedAdj = Number(adjustStockValue);
        if (
          adjustStockValue.trim() !== '' &&
          Number.isFinite(parsedAdj) &&
          Math.abs(parsedAdj - liveState.currentStock) > 0.001
        ) {
          payload.adjustedStock = parsedAdj;
        }
      }

      const url = isEditing
        ? `/api/medications/${medication!.id}`
        : `/api/patients/${targetPatientId}/medications`;
      const method = isEditing ? 'PATCH' : 'POST';

      const res = await authFetch(url, {
        method,
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || 'No se pudo guardar el medicamento.');
      }

      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al guardar.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!medication) return;
    setDeleting(true);
    try {
      const res = await authFetch(`/api/medications/${medication.id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('No se pudo eliminar.');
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

        {/* Sheet Header with Back button and quick Delete action */}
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
            {isEditing ? 'Detalle y pauta' : 'Nuevo medicamento'}
          </h3>
          {isEditing ? (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              aria-label="Eliminar medicamento"
              className="min-h-[48px] px-2.5 -mr-2 rounded-xl inline-flex items-center gap-1 text-xs font-bold text-[#DC2626]"
            >
              <Trash2 className="w-4 h-4" />
              <span>Eliminar</span>
            </button>
          ) : (
            <div className="w-14" />
          )}
        </div>

        {isEditing && confirmDelete && (
          <div className="mx-4 mt-3 rounded-2xl border border-red-200 bg-red-50 p-3.5 space-y-2.5 shrink-0">
            <p className="text-xs font-bold text-[#DC2626] text-center">
              ¿Seguro que quieres eliminar por completo «{medication?.name}» y todas sus cajas?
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
                <span>Sí, eliminar todo</span>
              </button>
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="p-4 space-y-4 overflow-y-auto flex-1">
          {/* Quick QR / Barcode / DataMatrix Scan Button */}
          <div className="space-y-2">
            <button
              type="button"
              onClick={() => setShowScanner(true)}
              className="w-full min-h-[48px] rounded-xl border border-[#0D9488] bg-[#F0FDFA] text-[#0D9488] text-sm font-bold inline-flex items-center justify-center gap-2 active:scale-[0.99] transition"
            >
              <QrCode className="w-4 h-4" />
              <span>Escanear QR o código de barras de la caja</span>
            </button>
            {scanNotice && (
              <p className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2 text-xs font-semibold text-[#15803D]">
                {scanNotice}
              </p>
            )}
          </div>

          {/* Patient selector when creating */}
          {!isEditing && patients.length > 1 && (
            <div>
              <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                Paciente *
              </label>
              <select
                value={targetPatientId}
                onChange={(e) => setTargetPatientId(e.target.value)}
                className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 text-sm font-semibold text-[#0F172A] focus:bg-white focus:border-[#0284C7] focus:outline-none"
              >
                {patients.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Nombre comercial + búsqueda CIMA */}
          <div>
            <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
              Nombre del medicamento *
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ej. Enalapril Cinfa 20 mg"
                className="flex-1 min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 text-sm text-[#0F172A] focus:bg-white focus:border-[#0284C7] focus:outline-none"
              />
              <button
                type="button"
                onClick={handleCimaLookup}
                disabled={cimaLoading}
                className="min-h-[48px] px-3.5 rounded-xl border border-[#0284C7] bg-[#F0F9FF] text-[#0284C7] text-xs font-bold inline-flex items-center gap-1.5 shrink-0"
              >
                {cimaLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Search className="w-4 h-4" />
                )}
                <span>CIMA</span>
              </button>
            </div>
          </div>

          {cimaError && <p className="text-xs text-[#D97706]">{cimaError}</p>}

          {cimaResults.length > 0 && (
            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] divide-y divide-[#E2E8F0] max-h-44 overflow-y-auto">
              {cimaResults.map((item, idx) => (
                <button
                  key={`${item.cnCode}-${idx}`}
                  type="button"
                  onClick={() => applyCima(item)}
                  className="w-full text-left px-3.5 py-3 hover:bg-sky-50 transition"
                >
                  <p className="text-xs font-bold text-[#0F172A] line-clamp-1">{item.name}</p>
                  <p className="text-[11px] text-[#64748B] line-clamp-1 mt-0.5">
                    {item.activeIngredient} · {item.dosePerUnit} · {item.unitsPerBox} uds
                  </p>
                </button>
              ))}
            </div>
          )}

          {/* Código Nacional */}
          <div>
            <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
              Código Nacional (CN 6 dígitos)
            </label>
            <input
              type="text"
              inputMode="numeric"
              maxLength={7}
              value={cnCode}
              onChange={(e) => setCnCode(e.target.value)}
              placeholder="Ej. 654321"
              className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 text-sm font-mono-code text-[#0F172A] focus:bg-white focus:border-[#0284C7] focus:outline-none"
            />
          </div>

          {/* Principio activo */}
          <div>
            <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
              Principio activo y dosis
            </label>
            <input
              type="text"
              value={activeIngredient}
              onChange={(e) => setActiveIngredient(e.target.value)}
              placeholder="Ej. Enalapril maleato 20 mg"
              className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 text-sm text-[#0F172A] focus:bg-white focus:border-[#0284C7] focus:outline-none"
            />
          </div>

          {/* Indicación */}
          <div>
            <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
              Indicación (para qué sirve)
            </label>
            <input
              type="text"
              value={indication}
              onChange={(e) => setIndication(e.target.value)}
              placeholder="Ej. Control de la tensión arterial"
              className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 text-sm text-[#0F172A] focus:bg-white focus:border-[#0284C7] focus:outline-none"
            />
          </div>

          {/* Modo de descuento */}
          <div>
            <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
              Modo de descuento de stock
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setDiscountMode('auto')}
                className={`flex-1 min-h-[48px] rounded-xl text-xs font-bold border transition ${
                  discountMode === 'auto'
                    ? 'bg-[#0284C7] text-white border-[#0284C7]'
                    : 'bg-[#F8FAFC] text-[#64748B] border-[#E2E8F0]'
                }`}
              >
                Automático (PTU)
              </button>
              <button
                type="button"
                onClick={() => setDiscountMode('manual')}
                className={`flex-1 min-h-[48px] rounded-xl text-xs font-bold border transition ${
                  discountMode === 'manual'
                    ? 'bg-[#0284C7] text-white border-[#0284C7]'
                    : 'bg-[#F8FAFC] text-[#64748B] border-[#E2E8F0]'
                }`}
              >
                Manual (-1 al tomar)
              </button>
            </div>
          </div>

          {/* Pauta horaria con atajos 1-0-0, 1-0-1, 1-1-1 */}
          <div className="space-y-2.5 pt-1">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-[#0F172A] flex items-center gap-1.5">
                <Clock className="w-4 h-4 text-[#0284C7]" />
                <span>Pauta diaria (Desayuno - Comida - Cena)</span>
              </label>
              <button
                type="button"
                onClick={addScheduleRow}
                className="min-h-[40px] px-2.5 text-xs font-bold text-[#0284C7] inline-flex items-center gap-1"
              >
                <Plus className="w-4 h-4" />
                <span>Añadir hora</span>
              </button>
            </div>

            <div className="flex gap-2 overflow-x-auto no-scrollbar pb-1">
              {[
                { label: '1-0-0', m: 1, t: 0, n: 0 },
                { label: '0-0-1', m: 0, t: 0, n: 1 },
                { label: '1-0-1', m: 1, t: 0, n: 1 },
                { label: '1-1-1', m: 1, t: 1, n: 1 },
              ].map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => applyQuickPattern(p.m, p.t, p.n)}
                  className="min-h-[40px] px-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-xs font-bold text-[#0F172A] tabular-nums shrink-0"
                >
                  {p.label}
                </button>
              ))}
            </div>

            {scheduleTimes.length === 0 ? (
              <p className="text-xs text-[#64748B] py-1">Sin horario fijo (a demanda).</p>
            ) : (
              <div className="space-y-2">
                {scheduleTimes.map((row, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <input
                      type="time"
                      value={row.time}
                      onChange={(e) => updateScheduleRow(idx, 'time', e.target.value)}
                      className="flex-1 min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3 text-sm tabular-nums text-[#0F172A]"
                    />
                    <div className="flex items-center gap-1.5 w-28">
                      <input
                        type="number"
                        step="0.25"
                        min="0.25"
                        value={row.dose}
                        onChange={(e) => updateScheduleRow(idx, 'dose', e.target.value)}
                        className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3 text-sm tabular-nums text-[#0F172A]"
                      />
                      <span className="text-xs text-[#64748B] shrink-0">ud</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeScheduleRow(idx)}
                      aria-label="Quitar toma"
                      className="min-h-[48px] min-w-[48px] rounded-xl text-[#64748B] hover:text-[#DC2626] hover:bg-red-50 flex items-center justify-center shrink-0"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Configuración de envase y aviso de stock mínimo */}
          <div className="space-y-3 pt-1">
            <div>
              <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                Unidades por caja habitual
              </label>
              <input
                type="number"
                min="1"
                step="1"
                value={unitsPerBox}
                onChange={(e) => setUnitsPerBox(e.target.value)}
                className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 text-sm tabular-nums text-[#0F172A]"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                Aviso de stock mínimo para Farmacia
              </label>
              <div className="flex gap-2">
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={minStock}
                  onChange={(e) => setMinStock(e.target.value)}
                  className="flex-1 min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 text-sm tabular-nums text-[#0F172A]"
                />
                <select
                  value={minStockType}
                  onChange={(e) => setMinStockType(e.target.value === 'days' ? 'days' : 'units')}
                  className="min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3 text-sm text-[#0F172A]"
                >
                  <option value="units">Unidades</option>
                  <option value="days">Días</option>
                </select>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-semibold text-[#0F172A]">
                  Disponible en farmacia desde{' '}
                  <span className="font-normal text-[#64748B]">(opcional)</span>
                </label>
                {nextPickupDate && (
                  <button
                    type="button"
                    onClick={() => setNextPickupDate('')}
                    className="text-xs font-bold text-[#64748B] hover:text-[#DC2626] px-1"
                  >
                    Quitar fecha
                  </button>
                )}
              </div>
              <div className="relative">
                <Calendar className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="date"
                  value={nextPickupDate}
                  onChange={(e) => setNextPickupDate(e.target.value)}
                  className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] pl-10 pr-3.5 text-sm tabular-nums text-[#0F172A] focus:bg-white focus:border-[#0284C7] focus:outline-none"
                />
              </div>
              <p className="mt-1 text-xs text-[#64748B]">
                Fecha oficial de próxima dispensación en receta electrónica. Déjalo vacío si no
                aplica.
              </p>
            </div>
          </div>

          {/* Caja inicial al crear */}
          {!isEditing && (
            <div className="border-t border-[#E2E8F0] pt-4 space-y-3">
              <label className="flex items-center gap-3 min-h-[48px] cursor-pointer">
                <input
                  type="checkbox"
                  checked={addInitialBox}
                  onChange={(e) => setAddInitialBox(e.target.checked)}
                  className="w-5 h-5 rounded border-slate-300 text-[#0284C7]"
                />
                <span className="text-sm font-bold text-[#0F172A]">
                  Registrar primera caja en stock ahora
                </span>
              </label>

              {addInitialBox && (
                <div className="space-y-3 rounded-2xl bg-[#F8FAFC] border border-[#E2E8F0] p-3.5">
                  <div>
                    <label className="block text-xs font-semibold text-[#0F172A] mb-1">
                      Fecha de caducidad (obligatoria) *
                    </label>
                    <input
                      type="date"
                      required={addInitialBox}
                      value={boxExpiryDate}
                      onChange={(e) => setBoxExpiryDate(e.target.value)}
                      className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-white px-3 text-sm tabular-nums text-[#0F172A]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#0F172A] mb-1">
                      Unidades actuales en la caja
                    </label>
                    <input
                      type="number"
                      min="0.5"
                      step="0.5"
                      value={boxUnits}
                      onChange={(e) => setBoxUnits(e.target.value)}
                      className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-white px-3 text-sm tabular-nums text-[#0F172A]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#0F172A] mb-1">
                      Lote / Código
                    </label>
                    <input
                      type="text"
                      value={boxBatchCode}
                      onChange={(e) => setBoxBatchCode(e.target.value)}
                      placeholder="Ej. LOTE-1"
                      className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-white px-3 text-sm font-mono-code text-[#0F172A]"
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* En edición: ajuste de stock y listado de cajas FEFO */}
          {isEditing && liveState && (
            <div className="border-t border-[#E2E8F0] pt-4 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                  Ajustar stock total actual (unidades)
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.5"
                  value={adjustStockValue}
                  onChange={(e) => setAdjustStockValue(e.target.value)}
                  className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 text-sm tabular-nums text-[#0F172A]"
                />
                <p className="mt-1 text-xs text-[#64748B]">
                  Fija el nuevo stock base sin alterar las tomas pasadas.
                </p>
              </div>

              {liveState.liveBoxes.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-bold text-[#0F172A]">
                    Cajas registradas (orden FEFO por caducidad)
                  </p>
                  <div className="rounded-xl border border-[#E2E8F0] divide-y divide-[#E2E8F0] bg-[#F8FAFC]">
                    {liveState.liveBoxes.map((b) => (
                      <div
                        key={b.id}
                        className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs"
                      >
                        <div>
                          <p className="font-mono-code font-bold text-[#0F172A]">
                            {b.batchCode} · {b.liveRemainingUnits} uds
                          </p>
                          <p className="text-[#64748B] tabular-nums">Cad. {b.expiryDate}</p>
                        </div>
                        <button
                          type="button"
                          disabled={deletingBoxId === b.id}
                          onClick={() => handleDeleteBox(b.id)}
                          aria-label="Eliminar caja"
                          className="min-h-[44px] min-w-[44px] rounded-xl text-[#64748B] hover:text-[#DC2626] flex items-center justify-center"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {error && (
            <p className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-medium text-[#DC2626]">
              {error}
            </p>
          )}

          <div className="space-y-2.5 pt-2">
            <button
              type="submit"
              disabled={saving}
              className="w-full min-h-[52px] rounded-xl bg-[#0284C7] text-white text-sm font-bold hover:bg-sky-700 disabled:opacity-60 inline-flex items-center justify-center gap-2"
            >
              {saving && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{isEditing ? 'Guardar cambios' : 'Crear medicamento'}</span>
            </button>

            {isEditing && (
              confirmDelete ? (
                <div className="rounded-2xl border border-red-200 bg-red-50 p-3.5 space-y-2.5">
                  <p className="text-xs font-bold text-[#DC2626] text-center">
                    ¿Seguro que quieres eliminar por completo «{medication?.name}» y todas sus cajas?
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
                      <span>Sí, eliminar todo</span>
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  disabled={deleting}
                  className="w-full min-h-[48px] rounded-xl border border-red-200 bg-red-50 text-[#DC2626] text-sm font-bold inline-flex items-center justify-center gap-1.5"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Eliminar medicamento por completo</span>
                </button>
              )
            )}
          </div>
        </form>
      </div>

      {showScanner && (
        <BarcodeScannerModal
          title="Escanear QR o código de barras"
          subtitle="Rellena el medicamento desde CIMA y los datos de la caja en stock"
          lookupCima={true}
          onClose={() => setShowScanner(false)}
          onResult={handleInlineScanResult}
        />
      )}
    </div>
  );
};

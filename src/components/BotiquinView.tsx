import React, { useMemo, useState } from 'react';
import { Loader2, Minus, Plus, Search, Trash2, UserPlus } from 'lucide-react';
import { authFetch } from '../lib/firebase';
import { parseTimeToMinutes } from '../lib/stockMath';
import { computeLiveMedicationState } from '../lib/stockMath';
import type { Medication, Patient, ScheduleTime } from '../types/ptu';
import { Icon3D } from './Icon3D';

interface BotiquinViewProps {
  patients: Patient[];
  medications: Medication[];
  selectedPatientId: string; // 'ALL' or patient UUID
  onSelectPatient: (id: string) => void;
  onAddPatient: () => void;
  onOpenAddBox: (med: Medication) => void;
  onOpenEditMed: (med: Medication) => void;
  onRefresh: () => void;
  nowTick: Date;
}

/**
 * Formats a scheduleTimes array into a clean clinical shorthand like "1-0-1"
 * (Morning 05:00-11:59, Afternoon 12:00-17:59, Night 18:00-04:59).
 */
export function formatPtuPattern(
  discountMode: 'auto' | 'manual',
  scheduleTimes: ScheduleTime[],
): string {
  if (discountMode === 'manual') {
    return 'Manual';
  }
  if (!Array.isArray(scheduleTimes) || scheduleTimes.length === 0) {
    return 'Auto · Sin horario';
  }

  let morning = 0;
  let noon = 0;
  let night = 0;

  for (const slot of scheduleTimes) {
    const parsed = parseTimeToMinutes(slot.time);
    const dose = Number(slot.dose) || 0;
    if (!parsed || dose <= 0) continue;
    if (parsed.hours >= 5 && parsed.hours < 12) {
      morning += dose;
    } else if (parsed.hours >= 12 && parsed.hours < 18) {
      noon += dose;
    } else {
      night += dose;
    }
  }

  return `Auto · ${morning}-${noon}-${night}`;
}

export const BotiquinView: React.FC<BotiquinViewProps> = ({
  patients,
  medications,
  selectedPatientId,
  onSelectPatient,
  onAddPatient,
  onOpenAddBox,
  onOpenEditMed,
  onRefresh,
  nowTick,
}) => {
  const [search, setSearch] = useState('');
  const [busyMedId, setBusyMedId] = useState<string | null>(null);
  const [confirmDeleteMedId, setConfirmDeleteMedId] = useState<string | null>(null);
  const [deletingMedId, setDeletingMedId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const patientNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of patients) map.set(p.id, p.name);
    return map;
  }, [patients]);

  const effectivePatientId = useMemo(() => {
    if (selectedPatientId && patients.some((p) => p.id === selectedPatientId)) {
      return selectedPatientId;
    }
    return patients[0]?.id ?? '';
  }, [patients, selectedPatientId]);

  const filteredMeds = useMemo(() => {
    const q = search.trim().toLowerCase();
    return medications
      .filter((m) => !effectivePatientId || m.patientId === effectivePatientId)
      .filter((m) => {
        if (!q) return true;
        return (
          m.name.toLowerCase().includes(q) ||
          (m.activeIngredient || '').toLowerCase().includes(q) ||
          (m.indication || '').toLowerCase().includes(q) ||
          (m.cnCode || '').includes(q)
        );
      })
      .map((med) => ({
        med,
        live: computeLiveMedicationState(med, nowTick),
      }));
  }, [medications, effectivePatientId, search, nowTick]);

  const handleQuickMinusOne = async (medId: string) => {
    setBusyMedId(medId);
    setActionError(null);
    try {
      const res = await authFetch(`/api/medications/${medId}/dose`, {
        method: 'POST',
        body: JSON.stringify({ amount: 1 }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || 'No se pudo descontar la unidad.');
      }
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Error al registrar toma.');
    } finally {
      setBusyMedId(null);
    }
  };

  const handleDeleteMedication = async (medId: string) => {
    setDeletingMedId(medId);
    setActionError(null);
    try {
      const res = await authFetch(`/api/medications/${medId}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || 'No se pudo eliminar el medicamento.');
      }
      setConfirmDeleteMedId(null);
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Error al eliminar el medicamento.');
    } finally {
      setDeletingMedId(null);
    }
  };

  if (patients.length === 0) {
    return (
      <div className="rounded-[16px] bg-white border border-[#E2E8F0] p-6 text-center space-y-4 mt-2">
        <div className="flex justify-center">
          <Icon3D name="paciente" size={104} />
        </div>
        <div className="space-y-1">
          <h2 className="text-base font-bold text-[#0F172A]">Añade tu primer paciente</h2>
          <p className="text-sm text-[#64748B] leading-relaxed">
            Crea el perfil de un familiar para registrar su medicación, cajas con caducidades y
            tarjeta sanitaria.
          </p>
        </div>
        <button
          type="button"
          onClick={onAddPatient}
          className="w-full min-h-[48px] px-5 rounded-xl bg-[#0284C7] text-white text-sm font-bold inline-flex items-center justify-center gap-2"
        >
          <UserPlus className="w-4 h-4" />
          <span>Crear primer paciente</span>
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Horizontal Thumb-Friendly Patient Selector Chips (without Todos) */}
      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar -mx-4 px-4 py-0.5">
        {patients.map((patient) => {
          const active = effectivePatientId === patient.id;
          return (
            <button
              key={patient.id}
              type="button"
              onClick={() => onSelectPatient(patient.id)}
              className={`min-h-[48px] px-4 rounded-full text-sm font-bold whitespace-nowrap shrink-0 border transition ${
                active
                  ? 'bg-[#0284C7] text-white border-[#0284C7]'
                  : 'bg-white text-[#0F172A] border-[#E2E8F0]'
              }`}
            >
              {patient.name}
            </button>
          );
        })}
      </div>

      {/* Compact Search Bar */}
      <div className="relative">
        <Search className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Buscar medicamento o principio activo..."
          className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-white pl-10 pr-4 text-sm text-[#0F172A] focus:border-[#0284C7] focus:outline-none"
        />
      </div>

      {actionError && (
        <p className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-semibold text-[#DC2626]">
          {actionError}
        </p>
      )}

      {/* Single-Column Vertical Medication List */}
      {filteredMeds.length === 0 ? (
        <div className="rounded-[16px] bg-white border border-[#E2E8F0] p-6 text-center space-y-3">
          <div className="flex justify-center">
            <Icon3D name="botiquin" size={104} />
          </div>
          <h3 className="text-base font-bold text-[#0F172A]">
            {search ? 'Sin coincidencias' : 'No hay medicamentos registrados'}
          </h3>
          <p className="text-sm text-[#64748B]">
            {search
              ? 'Prueba con otro término de búsqueda.'
              : 'Pulsa el botón + abajo a la derecha para escanear una caja, importar un PTU o añadirlo manualmente.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredMeds.map(({ med, live }) => {
            const stockColor =
              live.status === 'critical'
                ? 'text-[#DC2626]'
                : live.status === 'warning'
                  ? 'text-[#D97706]'
                  : 'text-[#16A34A]';

            const activeBoxCount = live.liveBoxes.filter((b) => b.liveRemainingUnits > 0).length;
            const subStockLabel =
              live.daysRemaining !== null
                ? `~${live.daysRemaining} ${live.daysRemaining === 1 ? 'día' : 'días'}`
                : `${activeBoxCount} ${activeBoxCount === 1 ? 'caja' : 'cajas'}`;

            const subtitleParts = [med.activeIngredient, med.dosePerUnit].filter(Boolean);
            const subtitleText =
              subtitleParts.length > 0
                ? subtitleParts.join(' · ')
                : med.indication || 'Sin principio activo especificado';

            const patternLabel = formatPtuPattern(med.discountMode, med.scheduleTimes);
            const patientName = patientNameMap.get(med.patientId);
            const isBusy = busyMedId === med.id;

            return (
              <article
                key={med.id}
                className="rounded-[16px] bg-white border border-[#E2E8F0] p-4 space-y-3.5"
              >
                {/* Top clickable zone: Left info + Right stock */}
                <button
                  type="button"
                  onClick={() => onOpenEditMed(med)}
                  className="w-full text-left flex items-start justify-between gap-3"
                >
                  {/* Left Zone */}
                  <div className="min-w-0 flex-1 space-y-1">
                    <h3 className="text-[16px] font-bold text-[#0F172A] leading-snug">
                      {med.name}
                    </h3>
                    <p className="text-[13px] text-[#64748B] leading-snug truncate">
                      {subtitleText}
                    </p>
                    <div className="pt-0.5 flex flex-wrap items-center gap-1.5 text-xs font-semibold text-[#0284C7] tabular-nums">
                      <span>{patternLabel}</span>
                      {selectedPatientId === 'ALL' && patientName && (
                        <>
                          <span className="text-[#64748B]" aria-hidden="true">
                            ·
                          </span>
                          <span className="text-[#64748B] font-medium">{patientName}</span>
                        </>
                      )}
                      {live.hasExpiredBox && (
                        <>
                          <span className="text-[#64748B]" aria-hidden="true">
                            ·
                          </span>
                          <span className="text-[#DC2626] font-bold">Caja caducada</span>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Right Zone */}
                  <div className="text-right shrink-0 pl-2">
                    <div
                      className={`text-[22px] font-extrabold tabular-nums leading-none ${stockColor}`}
                    >
                      {live.currentStock}
                    </div>
                    <p className="mt-1 text-xs font-semibold text-[#64748B] tabular-nums">
                      {subStockLabel}
                    </p>
                  </div>
                </button>

                {/* Card Footer: Quick Actions (-1, + Caja, and Delete) */}
                {confirmDeleteMedId === med.id ? (
                  <div className="pt-3 border-t border-[#E2E8F0] space-y-2.5">
                    <p className="text-xs font-bold text-[#DC2626]">
                      ¿Eliminar por completo «{med.name}» y todas sus cajas?
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteMedId(null)}
                        className="flex-1 min-h-[48px] px-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A] text-xs font-bold"
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        disabled={deletingMedId === med.id}
                        onClick={() => handleDeleteMedication(med.id)}
                        className="flex-1 min-h-[48px] px-3 rounded-xl bg-[#DC2626] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
                      >
                        {deletingMedId === med.id ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Trash2 className="w-4 h-4" />
                        )}
                        <span>Sí, eliminar</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="pt-3 border-t border-[#E2E8F0] flex items-center gap-2">
                    <button
                      type="button"
                      disabled={isBusy || live.currentStock <= 0}
                      onClick={() => handleQuickMinusOne(med.id)}
                      className="flex-1 min-h-[48px] px-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A] text-sm font-bold tabular-nums inline-flex items-center justify-center gap-1.5 active:scale-[0.98] transition disabled:opacity-40"
                    >
                      <Minus className="w-4 h-4 text-[#0284C7]" />
                      <span>1</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onOpenAddBox(med)}
                      className="flex-1 min-h-[48px] px-3 rounded-xl bg-[#0D9488] text-white text-sm font-bold inline-flex items-center justify-center gap-1.5 active:scale-[0.98] transition"
                    >
                      <Plus className="w-4 h-4" />
                      <span>Caja</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setConfirmDeleteMedId(med.id)}
                      aria-label={`Eliminar ${med.name}`}
                      title="Eliminar medicamento por completo"
                      className="min-h-[48px] min-w-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-[#64748B] hover:text-[#DC2626] hover:border-red-200 hover:bg-red-50 flex items-center justify-center shrink-0 active:scale-[0.98] transition"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};

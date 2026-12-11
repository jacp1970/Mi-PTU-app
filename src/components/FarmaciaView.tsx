import React, { useMemo, useState } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  CreditCard,
  Edit3,
  Loader2,
  Plus,
  QrCode,
  Trash2,
  UserPlus,
} from 'lucide-react';
import { authFetch } from '../lib/supabase';
import { getMedicationPickupState } from '../lib/pickupStatus';
import { getPtuExpiryStatus } from '../lib/ptuExpiry';
import { computeLiveMedicationState } from '../lib/stockMath';
import type { Medication, Patient } from '../types/ptu';
import { BarcodeDisplay } from './BarcodeDisplay';
import { Icon3D } from './Icon3D';

interface FarmaciaViewProps {
  patients: Patient[];
  medications: Medication[];
  selectedPatientId: string; // 'ALL' or patient UUID
  onSelectPatient: (id: string) => void;
  onEditPatient: (patient: Patient) => void;
  onAddPatient: () => void;
  onOpenAddBox: (med: Medication) => void;
  onOpenScanBox: () => void;
  onRefresh: () => void;
  nowTick: Date;
}

export const FarmaciaView: React.FC<FarmaciaViewProps> = ({
  patients,
  medications,
  selectedPatientId,
  onSelectPatient,
  onEditPatient,
  onAddPatient,
  onOpenAddBox,
  onOpenScanBox,
  onRefresh,
  nowTick,
}) => {
  const [confirmDeleteMedId, setConfirmDeleteMedId] = useState<string | null>(null);
  const [deletingMedId, setDeletingMedId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const handleDeleteMedication = async (medId: string) => {
    setDeletingMedId(medId);
    setActionError(null);
    try {
      const res = await authFetch(`/api/medications/${medId}`, { method: 'DELETE' });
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

  const effectivePatientId = useMemo(() => {
    if (selectedPatientId && patients.some((p) => p.id === selectedPatientId)) {
      return selectedPatientId;
    }
    return patients[0]?.id ?? '';
  }, [patients, selectedPatientId]);

  // Featured patient for the top CIP barcode card
  const featuredPatient = useMemo(() => {
    return patients.find((p) => p.id === effectivePatientId) ?? patients[0] ?? null;
  }, [patients, effectivePatientId]);

  const shoppingList = useMemo(() => {
    return medications
      .filter((m) => !effectivePatientId || m.patientId === effectivePatientId)
      .map((med) => {
        const live = computeLiveMedicationState(med, nowTick);
        const pickup = getMedicationPickupState(med, live, nowTick);
        return { med, live, pickup };
      })
      .filter((item) => item.pickup.shouldShowInPharmacy)
      .sort((a, b) => {
        // 1. Disponibles hoy primero; debajo los que toca esperar
        if (a.pickup.canPickupToday !== b.pickup.canPickupToday) {
          return a.pickup.canPickupToday ? -1 : 1;
        }
        // 2. Entre los que toca esperar, primero sin stock (rojo) y luego los más próximos
        if (!a.pickup.canPickupToday && !b.pickup.canPickupToday) {
          const aZero = a.live.currentStock <= 0 ? 0 : 1;
          const bZero = b.live.currentStock <= 0 ? 0 : 1;
          if (aZero !== bZero) return aZero - bZero;
          const aDays = a.pickup.daysUntilPickup ?? 9999;
          const bDays = b.pickup.daysUntilPickup ?? 9999;
          if (aDays !== bDays) return aDays - bDays;
        }
        // 3. Desempate por menor stock actual
        return a.live.currentStock - b.live.currentStock;
      });
  }, [medications, effectivePatientId, nowTick]);

  if (patients.length === 0) {
    return (
      <div className="rounded-[16px] bg-white border border-[#E2E8F0] p-6 text-center space-y-4 mt-2">
        <div className="flex justify-center">
          <Icon3D name="farmacia" size={104} />
        </div>
        <div className="space-y-1">
          <h2 className="text-base font-bold text-[#0F172A]">Modo Farmacia</h2>
          <p className="text-sm text-[#64748B] leading-relaxed">
            Crea un paciente con su código CIP para enseñar el código de barras en el mostrador de
            la farmacia.
          </p>
        </div>
        <button
          type="button"
          onClick={onAddPatient}
          className="w-full min-h-[48px] px-5 rounded-xl bg-[#0D9488] text-white text-sm font-bold inline-flex items-center justify-center gap-2"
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

      {/* Top Featured Health Card + High-Contrast CIP Barcode */}
      {featuredPatient && (
        <section className="rounded-[16px] bg-white border border-[#E2E8F0] p-4 space-y-3.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <Icon3D name="paciente" size={64} />
              <div className="min-w-0">
                <p className="text-xs font-bold text-[#0D9488]">Tarjeta sanitaria</p>
                <h2 className="text-lg font-extrabold text-[#0F172A] truncate">
                  {featuredPatient.name}
                </h2>
                {featuredPatient.notes && (
                  <p className="text-xs text-[#64748B] mt-0.5">{featuredPatient.notes}</p>
                )}
                {(() => {
                  const ptuStatus = getPtuExpiryStatus(featuredPatient, nowTick);
                  if (!ptuStatus) return null;
                  const tone =
                    ptuStatus.severity === 'expired' || ptuStatus.severity === 'urgent'
                      ? 'text-[#DC2626] font-bold'
                      : ptuStatus.severity === 'warning'
                        ? 'text-[#B45309] font-bold'
                        : 'text-[#64748B] font-medium';
                  return (
                    <p className={`text-xs mt-1 inline-flex items-center gap-1 tabular-nums ${tone}`}>
                      <CalendarClock className="w-3.5 h-3.5 shrink-0" />
                      <span>{ptuStatus.shortLabel}</span>
                    </p>
                  );
                })()}
              </div>
            </div>
            <button
              type="button"
              onClick={() => onEditPatient(featuredPatient)}
              aria-label="Editar paciente"
              className="min-h-[48px] min-w-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A] flex items-center justify-center shrink-0"
            >
              <Edit3 className="w-4 h-4" />
            </button>
          </div>

          {featuredPatient.cipCode ? (
            <BarcodeDisplay
              value={featuredPatient.cipCode}
              label="Muestra este código de barras en el mostrador"
            />
          ) : (
            <div className="rounded-xl bg-[#F8FAFC] border border-dashed border-[#E2E8F0] p-4 text-center space-y-2.5">
              <CreditCard className="w-6 h-6 text-[#64748B] mx-auto" />
              <p className="text-xs text-[#64748B]">
                {featuredPatient.name} aún no tiene código CIP asignado.
              </p>
              <button
                type="button"
                onClick={() => onEditPatient(featuredPatient)}
                className="min-h-[48px] px-4 rounded-xl bg-[#0284C7] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>Añadir CIP en ficha de paciente</span>
              </button>
            </div>
          )}
        </section>
      )}

      {/* Shopping List Section */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <div>
            <h3 className="text-base font-extrabold text-[#0F172A]">Lista para comprar</h3>
            <span className="text-xs font-extrabold text-[#DC2626] tabular-nums">
              {shoppingList.length} {shoppingList.length === 1 ? 'pendiente' : 'pendientes'}
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenScanBox}
            className="min-h-[44px] px-3.5 rounded-xl border border-[#0D9488] bg-[#F0FDFA] text-[#0D9488] text-xs font-bold inline-flex items-center gap-1.5 shrink-0 active:scale-[0.98] transition"
          >
            <QrCode className="w-4 h-4" />
            <span>Escanear caja</span>
          </button>
        </div>

        {actionError && (
          <p className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-semibold text-[#DC2626]">
            {actionError}
          </p>
        )}

        {shoppingList.length === 0 ? (
          <div className="rounded-[16px] bg-white border border-[#E2E8F0] p-6 text-center space-y-2.5">
            <CheckCircle2 className="w-10 h-10 text-[#16A34A] mx-auto" />
            <h4 className="text-base font-bold text-[#0F172A]">No falta ningún medicamento</h4>
            <p className="text-xs text-[#64748B] leading-relaxed">
              Todos los tratamientos están por encima del stock mínimo y sin recogidas previstas en
              los próximos 7 días.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {shoppingList.map(({ med, live, pickup }) => {
              const badgeClass =
                pickup.badgeTone === 'green'
                  ? 'bg-emerald-50 border-emerald-200 text-[#15803D]'
                  : pickup.badgeTone === 'red'
                    ? 'bg-red-50 border-red-200 text-[#DC2626]'
                    : 'bg-amber-50 border-amber-200 text-[#B45309]';
              const dotClass =
                pickup.badgeTone === 'green'
                  ? 'bg-[#16A34A]'
                  : pickup.badgeTone === 'red'
                    ? 'bg-[#DC2626]'
                    : 'bg-[#D97706]';

              return (
                <article
                  key={med.id}
                  className="rounded-[16px] bg-white border border-[#E2E8F0] p-4 space-y-3.5"
                >
                  <div
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-extrabold tabular-nums ${badgeClass}`}
                  >
                    <span className={`w-2 h-2 rounded-full shrink-0 ${dotClass}`} />
                    <span>{pickup.badgeLabel}</span>
                  </div>

                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <h4 className="text-[16px] font-bold text-[#0F172A] leading-snug">
                        {med.name}
                      </h4>
                      <p className="text-[13px] text-[#64748B] truncate">
                        {[
                          med.activeIngredient,
                          med.dosePerUnit,
                          med.cnCode ? `CN ${med.cnCode}` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ') || 'Reponer en farmacia'}
                      </p>
                      <p className="text-xs font-semibold text-[#64748B] tabular-nums">
                        Sugerido: {Math.max(1, live.recommendedBoxes)}{' '}
                        {Math.max(1, live.recommendedBoxes) === 1 ? 'caja' : 'cajas'} (
                        {med.unitsPerBox} uds)
                      </p>
                    </div>

                    <div className="text-right shrink-0">
                      <div
                        className={`text-[22px] font-extrabold tabular-nums leading-none ${
                          live.needsPurchase ? 'text-[#DC2626]' : 'text-[#0F172A]'
                        }`}
                      >
                        {live.currentStock}
                      </div>
                      <p className="mt-1 text-xs font-semibold text-[#64748B] tabular-nums">
                        Mín. {live.effectiveMinUnits}
                      </p>
                    </div>
                  </div>

                  {confirmDeleteMedId === med.id ? (
                    <div className="rounded-xl border border-red-200 bg-red-50 p-3 space-y-2.5">
                      <p className="text-xs font-bold text-[#DC2626] text-center">
                        ¿Eliminar por completo «{med.name}» y todas sus cajas?
                      </p>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteMedId(null)}
                          className="flex-1 min-h-[44px] rounded-xl border border-[#E2E8F0] bg-white text-[#0F172A] text-xs font-bold"
                        >
                          Cancelar
                        </button>
                        <button
                          type="button"
                          disabled={deletingMedId === med.id}
                          onClick={() => handleDeleteMedication(med.id)}
                          className="flex-1 min-h-[44px] rounded-xl bg-[#DC2626] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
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
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenAddBox(med)}
                        className="flex-1 min-h-[48px] px-4 rounded-xl bg-[#0D9488] text-white text-sm font-bold inline-flex items-center justify-center gap-2 active:scale-[0.98] transition"
                      >
                        <Plus className="w-4 h-4" />
                        <span>Recogido (+ caja)</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteMedId(med.id)}
                        aria-label={`Eliminar medicamento ${med.name}`}
                        className="min-h-[48px] min-w-[48px] rounded-xl border border-red-200 bg-red-50 text-[#DC2626] flex items-center justify-center shrink-0 active:scale-[0.98] transition"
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
      </section>
    </div>
  );
};

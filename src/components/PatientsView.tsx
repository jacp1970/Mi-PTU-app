import React from 'react';
import { AlertTriangle, Bell, CalendarClock, CreditCard, Edit3, Plus } from 'lucide-react';
import { getMedicationPickupState } from '../lib/pickupStatus';
import { getPtuExpiryStatus } from '../lib/ptuExpiry';
import { computeLiveMedicationState } from '../lib/stockMath';
import type { Medication, Patient } from '../types/ptu';
import { Icon3D } from './Icon3D';

interface PatientsViewProps {
  patients: Patient[];
  medications: Medication[];
  onAddPatient: () => void;
  onEditPatient: (patient: Patient) => void;
  onOpenBotiquin: (patientId: string) => void;
  onOpenFarmacia: (patientId: string) => void;
  nowTick: Date;
}

function formatBirthDate(iso: string | null): string | null {
  if (!iso) return null;
  const parts = iso.split('-');
  if (parts.length !== 3) return iso;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

export const PatientsView: React.FC<PatientsViewProps> = ({
  patients,
  medications,
  onAddPatient,
  onEditPatient,
  onOpenBotiquin,
  onOpenFarmacia,
  nowTick,
}) => {
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <Icon3D name="paciente" size={64} />
          <div className="min-w-0">
            <h2 className="text-base font-extrabold text-[#0F172A]">Pacientes del grupo</h2>
            <p className="text-xs text-[#64748B]">Perfiles y tarjetas sanitarias</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onAddPatient}
          className="min-h-[48px] px-4 rounded-xl bg-[#0284C7] text-white text-sm font-bold inline-flex items-center gap-1.5 shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>Añadir</span>
        </button>
      </div>

      {patients.length === 0 ? (
        <div className="rounded-[16px] bg-white border border-[#E2E8F0] p-6 text-center space-y-3">
          <div className="flex justify-center">
            <Icon3D name="paciente" size={104} />
          </div>
          <h3 className="text-base font-bold text-[#0F172A]">Sin pacientes registrados</h3>
          <p className="text-sm text-[#64748B]">
            Crea perfiles individuales para cada familiar cuyo tratamiento quieras controlar.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {patients.map((patient) => {
            const meds = medications.filter((m) => m.patientId === patient.id);
            const pendingCount = meds.filter((m) => {
              const live = computeLiveMedicationState(m, nowTick);
              return getMedicationPickupState(m, live, nowTick).shouldShowInPharmacy;
            }).length;
            const birthFormatted = formatBirthDate(patient.birthDate);
            const ptuStatus = getPtuExpiryStatus(patient, nowTick);

            return (
              <article
                key={patient.id}
                className="rounded-[16px] bg-white border border-[#E2E8F0] p-4 space-y-3.5"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <h3 className="text-[16px] font-bold text-[#0F172A] truncate">
                      {patient.name}
                    </h3>
                    <p className="text-[13px] text-[#64748B] flex flex-wrap items-center gap-x-1.5">
                      <span className="tabular-nums">{meds.length} medicamentos</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={`tabular-nums font-bold ${
                          pendingCount > 0 ? 'text-[#DC2626]' : 'text-[#16A34A]'
                        }`}
                      >
                        {pendingCount > 0 ? `${pendingCount} por comprar` : 'Stock al día'}
                      </span>
                      {birthFormatted && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">{birthFormatted}</span>
                        </>
                      )}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => onEditPatient(patient)}
                    aria-label={`Editar ${patient.name}`}
                    className="min-h-[48px] min-w-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A] flex items-center justify-center shrink-0"
                  >
                    <Edit3 className="w-4 h-4" />
                  </button>
                </div>

                {patient.cipCode && (
                  <div className="flex items-center gap-2 text-xs text-[#0F172A]">
                    <CreditCard className="w-4 h-4 text-[#0284C7] shrink-0" />
                    <span className="text-[#64748B]">CIP:</span>
                    <span className="font-mono-code font-bold tabular-nums">{patient.cipCode}</span>
                  </div>
                )}

                {ptuStatus && (
                  <div
                    className={`rounded-xl px-3 py-2 flex items-center justify-between gap-2 text-xs ${
                      ptuStatus.severity === 'expired' || ptuStatus.severity === 'urgent'
                        ? 'bg-red-50 border border-red-200 text-[#DC2626]'
                        : ptuStatus.severity === 'warning'
                          ? 'bg-amber-50 border border-amber-200 text-[#B45309]'
                          : 'bg-[#F8FAFC] border border-[#E2E8F0] text-[#0F172A]'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {ptuStatus.shouldAlert || ptuStatus.isExpired ? (
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                      ) : (
                        <CalendarClock className="w-4 h-4 text-[#0284C7] shrink-0" />
                      )}
                      <div className="min-w-0">
                        <p className="font-bold leading-snug tabular-nums">
                          {ptuStatus.shortLabel}
                        </p>
                        <p className="text-[11px] opacity-85 tabular-nums">
                          Caduca: {ptuStatus.formattedExpiryDate}
                          {ptuStatus.alertEnabled
                            ? ` · Aviso ${ptuStatus.alertDaysBefore}d antes`
                            : ' · Aviso desactivado'}
                        </p>
                      </div>
                    </div>
                    {ptuStatus.alertEnabled && (
                      <Bell className="w-3.5 h-3.5 shrink-0 opacity-80" />
                    )}
                  </div>
                )}

                {patient.notes && (
                  <p className="text-xs text-[#64748B] leading-relaxed">{patient.notes}</p>
                )}

                <div className="pt-3 border-t border-[#E2E8F0] flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenBotiquin(patient.id)}
                    className="flex-1 min-h-[48px] px-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A] text-xs font-bold"
                  >
                    Botiquín
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenFarmacia(patient.id)}
                    className="flex-1 min-h-[48px] px-3 rounded-xl bg-[#0D9488] text-white text-xs font-bold"
                  >
                    Farmacia (Código CIP)
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};

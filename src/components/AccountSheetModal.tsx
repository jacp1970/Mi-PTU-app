import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Loader2,
  LogOut,
  ShieldAlert,
  Trash2,
  UserX,
} from 'lucide-react';
import { authFetch } from '../lib/supabase';
import { PWAInstallButton } from './PWAInstallButton';

interface AccountSheetModalProps {
  displayName: string;
  email: string;
  groupCount: number;
  patientCount: number;
  onClose: () => void;
  onLogOut: () => void;
  onDataWiped: () => void;
  onAccountDeleted: () => void;
}

type ConfirmMode = 'none' | 'wipe-data' | 'delete-account';

export const AccountSheetModal: React.FC<AccountSheetModalProps> = ({
  displayName,
  email,
  groupCount,
  patientCount,
  onClose,
  onLogOut,
  onDataWiped,
  onAccountDeleted,
}) => {
  const [confirmMode, setConfirmMode] = useState<ConfirmMode>('none');
  const [confirmText, setConfirmText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const expectedKeyword = confirmMode === 'delete-account' ? 'ELIMINAR' : 'BORRAR';
  const isConfirmed = confirmText.trim().toUpperCase() === expectedKeyword;

  const openConfirm = (mode: ConfirmMode) => {
    setConfirmMode(mode);
    setConfirmText('');
    setError(null);
  };

  const handleWipeData = async () => {
    if (!isConfirmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await authFetch('/api/account/wipe-data', { method: 'POST' });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'No se pudieron borrar todos los datos.');
      }
      onDataWiped();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al borrar los datos.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (!isConfirmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await authFetch('/api/account', { method: 'DELETE' });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'No se pudo eliminar la cuenta.');
      }
      onAccountDeleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al eliminar la cuenta.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50">
      <div className="w-full max-w-[430px] rounded-t-3xl bg-white border-t border-[#E2E8F0] max-h-[92dvh] flex flex-col overflow-hidden pb-safe">
        <div className="w-10 h-1.5 bg-[#E2E8F0] rounded-full mx-auto mt-3 shrink-0" />

        <div className="flex items-center justify-between px-4 py-2 border-b border-[#E2E8F0] shrink-0">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (confirmMode !== 'none') {
                openConfirm('none');
              } else {
                onClose();
              }
            }}
            className="min-h-[48px] px-2 -ml-2 rounded-xl inline-flex items-center gap-1.5 text-sm font-semibold text-[#0284C7] disabled:opacity-50"
          >
            <ArrowLeft className="w-5 h-5" />
            <span>Volver</span>
          </button>
          <h3 className="text-base font-bold text-[#0F172A]">
            {confirmMode === 'wipe-data'
              ? 'Borrar todos los datos'
              : confirmMode === 'delete-account'
                ? 'Eliminar cuenta'
                : 'Tu cuenta'}
          </h3>
          <div className="w-14" />
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {confirmMode === 'none' && (
            <>
              <div className="rounded-2xl bg-[#F8FAFC] border border-[#E2E8F0] p-4 space-y-1.5">
                <p className="text-sm font-bold text-[#0F172A]">{displayName}</p>
                <p className="text-xs text-[#64748B] break-all">{email}</p>
                <p className="text-[11px] font-medium text-[#64748B] pt-1">
                  {groupCount} {groupCount === 1 ? 'familia' : 'familias'} · {patientCount}{' '}
                  {patientCount === 1 ? 'paciente en la familia activa' : 'pacientes en la familia activa'}
                </p>
              </div>

              <PWAInstallButton />

              <button
                type="button"
                onClick={onLogOut}
                className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A] text-sm font-bold inline-flex items-center justify-center gap-2 active:scale-[0.99] transition"
              >
                <LogOut className="w-4 h-4 text-[#64748B]" />
                <span>Cerrar sesión</span>
              </button>

              {/* Privacy & Data Deletion Zone */}
              <div className="rounded-2xl border border-red-200 bg-red-50/60 p-4 space-y-3">
                <div className="flex items-start gap-2.5">
                  <ShieldAlert className="w-5 h-5 text-[#DC2626] shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-bold text-[#991B1B]">Privacidad y borrado total</p>
                    <p className="text-xs text-[#7F1D1D] leading-relaxed">
                      Controla tus datos almacenados. Estas acciones son permanentes y no se pueden
                      deshacer.
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => openConfirm('wipe-data')}
                  className="w-full rounded-xl border border-red-200 bg-white p-3 text-left flex items-start gap-3 active:scale-[0.99] transition"
                >
                  <div className="h-10 w-10 rounded-xl bg-red-50 text-[#DC2626] flex items-center justify-center shrink-0">
                    <Trash2 className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-[#991B1B]">Borrar todos mis datos</p>
                    <p className="text-xs text-[#64748B] leading-snug mt-0.5">
                      Elimina tus familias, pacientes, medicamentos, cajas, fechas PTU y caché local
                      manteniendo tu acceso.
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => openConfirm('delete-account')}
                  className="w-full rounded-xl bg-[#DC2626] p-3 text-left text-white flex items-start gap-3 active:scale-[0.99] transition"
                >
                  <div className="h-10 w-10 rounded-xl bg-white/15 text-white flex items-center justify-center shrink-0">
                    <UserX className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-white">Eliminar cuenta definitivamente</p>
                    <p className="text-xs text-red-100 leading-snug mt-0.5">
                      Borra todos tus datos y elimina por completo tu correo, contraseña y nombre.
                    </p>
                  </div>
                </button>
              </div>
            </>
          )}

          {confirmMode !== 'none' && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-red-200 bg-red-50 p-4 space-y-2.5">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="w-5 h-5 text-[#DC2626] shrink-0 mt-0.5" />
                  <div className="space-y-1.5 text-xs text-[#7F1D1D] leading-relaxed">
                    <p className="text-sm font-bold text-[#991B1B]">
                      {confirmMode === 'delete-account'
                        ? 'Vas a eliminar tu cuenta y todos tus datos para siempre'
                        : 'Vas a borrar todos los datos guardados de tu cuenta'}
                    </p>
                    <ul className="list-disc pl-4 space-y-1">
                      <li>
                        Se eliminarán permanentemente todas tus familias creadas o individuales, sus
                        pacientes, tarjetas sanitarias/CIP, caducidades PTU, medicamentos, pautas y
                        cajas en stock.
                      </li>
                      <li>
                        Si perteneces a una familia creada por otra persona, simplemente saldrás de
                        ella para no borrar los datos de otros familiares.
                      </li>
                      <li>Se limpiarán todos los datos y cachés guardados en este dispositivo.</li>
                      {confirmMode === 'delete-account' && (
                        <li className="font-bold text-[#991B1B]">
                          También se borrará definitivamente tu usuario de acceso (correo{' '}
                          <span className="underline">{email}</span>, contraseña y nombre).
                        </li>
                      )}
                    </ul>
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="confirm-danger-input"
                  className="block text-xs font-bold text-[#0F172A]"
                >
                  Escribe <span className="text-[#DC2626]">{expectedKeyword}</span> para confirmar:
                </label>
                <input
                  id="confirm-danger-input"
                  type="text"
                  autoComplete="off"
                  autoCapitalize="characters"
                  value={confirmText}
                  disabled={busy}
                  onChange={(e) => setConfirmText(e.target.value)}
                  placeholder={expectedKeyword}
                  className="w-full min-h-[48px] rounded-xl border border-[#CBD5E1] bg-white px-3.5 text-sm font-bold tracking-wide text-[#0F172A] focus:border-[#DC2626] focus:outline-none"
                />
              </div>

              {error && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-[#DC2626]">
                  {error}
                </div>
              )}

              <div className="flex gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => openConfirm('none')}
                  className="flex-1 min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A] text-sm font-bold disabled:opacity-50"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={!isConfirmed || busy}
                  onClick={() =>
                    void (confirmMode === 'delete-account'
                      ? handleDeleteAccount()
                      : handleWipeData())
                  }
                  className="flex-1 min-h-[48px] rounded-xl bg-[#DC2626] text-white text-sm font-bold inline-flex items-center justify-center gap-2 disabled:opacity-40"
                >
                  {busy ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>
                        {confirmMode === 'delete-account' ? 'Eliminando...' : 'Borrando...'}
                      </span>
                    </>
                  ) : (
                    <span>
                      {confirmMode === 'delete-account' ? 'Eliminar cuenta' : 'Borrar datos'}
                    </span>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

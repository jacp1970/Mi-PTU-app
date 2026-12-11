import React, { useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Copy,
  Edit3,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Share2,
  Trash2,
  UserCheck,
  Users,
} from 'lucide-react';
import { authFetch } from '../lib/supabase';
import type { FamilyGroupSummary, GroupFullState, UserProfile } from '../types/ptu';
import { Icon3D } from './Icon3D';

interface FamilyGroupsViewProps {
  user: UserProfile;
  groups: FamilyGroupSummary[];
  activeGroupState: GroupFullState | null;
  onSelectGroup: (groupId: string) => void;
  onReloadAll: (selectGroupId?: string) => void;
}

export const FamilyGroupsView: React.FC<FamilyGroupsViewProps> = ({
  user,
  groups,
  activeGroupState,
  onSelectGroup,
  onReloadAll,
}) => {
  const [openedGroupId, setOpenedGroupId] = useState<string | null>(null);
  const [addSheetOpen, setAddSheetOpen] = useState(false);

  const [newGroupName, setNewGroupName] = useState('');
  const [creatingGroup, setCreatingGroup] = useState(false);

  const [joinInput, setJoinInput] = useState('');
  const [joining, setJoining] = useState(false);

  const [renameText, setRenameText] = useState('');
  const [savingRename, setSavingRename] = useState(false);

  const [copied, setCopied] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deletingGroup, setDeletingGroup] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  const activeGroupId = activeGroupState?.group.id ?? null;
  const openedGroup = groups.find((g) => g.id === openedGroupId) ?? null;
  const inviteLink = openedGroup
    ? `${window.location.origin}/?invite=${openedGroup.inviteCode}`
    : '';

  const openFamilyDetail = (group: FamilyGroupSummary) => {
    setFeedback(null);
    setConfirmDelete(false);
    setConfirmLeave(false);
    setCopied(false);
    setRenameText(group.name);
    onSelectGroup(group.id);
    setOpenedGroupId(group.id);
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGroupName.trim()) return;
    setCreatingGroup(true);
    setFeedback(null);
    try {
      const res = await authFetch('/api/groups', {
        method: 'POST',
        body: JSON.stringify({ name: newGroupName.trim() }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        group?: { id: string };
        error?: string;
      };
      if (!res.ok || !data.group) {
        throw new Error(data.error || 'No se pudo crear el grupo.');
      }
      setNewGroupName('');
      setAddSheetOpen(false);
      setFeedback({ type: 'ok', text: 'Familia creada correctamente.' });
      onReloadAll(data.group.id);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Error al crear grupo.',
      });
    } finally {
      setCreatingGroup(false);
    }
  };

  const handleJoinByCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = joinInput.trim();
    if (!raw) return;

    let code = raw;
    try {
      if (raw.includes('invite=') || raw.includes('/invite/')) {
        const parsed = new URL(raw);
        const pathMatch = /^\/invite\/([A-Za-z0-9_-]+)/i.exec(parsed.pathname);
        code = parsed.searchParams.get('invite') || pathMatch?.[1] || raw;
      }
    } catch {
      const queryMatch = /invite=([A-Za-z0-9_-]+)/i.exec(raw);
      const pathMatch = /\/invite\/([A-Za-z0-9_-]+)/i.exec(raw);
      if (queryMatch) code = queryMatch[1];
      else if (pathMatch) code = pathMatch[1];
    }
    code = code.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (!code) return;

    setJoining(true);
    setFeedback(null);
    try {
      const res = await authFetch(`/api/invites/${encodeURIComponent(code.trim())}/accept`, {
        method: 'POST',
      });
      const data = (await res.json().catch(() => ({}))) as {
        group?: { id: string; name: string };
        error?: string;
      };
      if (!res.ok || !data.group) {
        throw new Error(data.error || 'Invitación no válida.');
      }
      setJoinInput('');
      setAddSheetOpen(false);
      setFeedback({ type: 'ok', text: `Te has unido a "${data.group.name}".` });
      onReloadAll(data.group.id);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo unir al grupo.',
      });
    } finally {
      setJoining(false);
    }
  };

  const handleCopyInvite = async () => {
    if (!inviteLink) return;
    try {
      await navigator.clipboard.writeText(inviteLink);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setFeedback({ type: 'error', text: 'Copia manualmente el enlace mostrado.' });
    }
  };

  const handleShareInvite = async () => {
    if (!inviteLink || !openedGroup) return;
    if (navigator.share) {
      try {
        await navigator.share({
          title: `Invitación a ${openedGroup.name} en Mi PTU`,
          text: `Únete a nuestro grupo familiar "${openedGroup.name}" en Mi PTU:`,
          url: inviteLink,
        });
      } catch {
        // User cancelled share sheet
      }
    } else {
      await handleCopyInvite();
    }
  };

  const handleRegenerateInvite = async () => {
    if (!openedGroup) return;
    setRegenerating(true);
    setFeedback(null);
    try {
      const res = await authFetch(`/api/groups/${openedGroup.id}/regenerate-invite`, {
        method: 'POST',
      });
      if (!res.ok) throw new Error('No se pudo renovar el enlace.');
      setFeedback({ type: 'ok', text: 'Enlace de invitación renovado.' });
      onReloadAll(openedGroup.id);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Error al renovar enlace.',
      });
    } finally {
      setRegenerating(false);
    }
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!openedGroup || !renameText.trim()) return;
    setSavingRename(true);
    setFeedback(null);
    try {
      const res = await authFetch(`/api/groups/${openedGroup.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: renameText.trim() }),
      });
      if (!res.ok) throw new Error('No se pudo actualizar el nombre.');
      setFeedback({ type: 'ok', text: 'Nombre de la familia actualizado.' });
      onReloadAll(openedGroup.id);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Error al renombrar.',
      });
    } finally {
      setSavingRename(false);
    }
  };

  const handleLeaveGroup = async (groupId: string) => {
    try {
      const res = await authFetch(`/api/groups/${groupId}/leave`, { method: 'POST' });
      if (!res.ok) throw new Error('No se pudo abandonar el grupo.');
      setConfirmLeave(false);
      setOpenedGroupId(null);
      onReloadAll();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Error al abandonar el grupo.',
      });
    }
  };

  const handleDeleteGroup = async (groupId: string) => {
    setDeletingGroup(true);
    setFeedback(null);
    try {
      const res = await authFetch(`/api/groups/${groupId}`, { method: 'DELETE' });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || 'No se pudo eliminar el grupo familiar.');
      }
      setConfirmDelete(false);
      setOpenedGroupId(null);
      setFeedback({ type: 'ok', text: 'Familia eliminada correctamente.' });
      onReloadAll();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Error al eliminar la familia.',
      });
    } finally {
      setDeletingGroup(false);
    }
  };

  return (
    <div className="space-y-3">
      {/* Compact Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-base font-extrabold text-[#0F172A]">Familias activas</h2>
          <p className="text-xs text-[#64748B]">Toca una familia para modificar, compartir o eliminar</p>
        </div>
        <button
          type="button"
          onClick={() => {
            setFeedback(null);
            setAddSheetOpen(true);
          }}
          className="min-h-[44px] px-3.5 rounded-xl bg-[#0284C7] text-white text-xs font-bold inline-flex items-center gap-1.5 shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>Añadir</span>
        </button>
      </div>

      {feedback && !openedGroup && !addSheetOpen && (
        <div
          className={`rounded-xl px-3.5 py-2.5 text-xs font-bold border ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-[#16A34A]'
              : 'bg-red-50 border-red-200 text-[#DC2626]'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Hyper-Reduced Family List */}
      <div className="space-y-2">
        {groups.map((g) => {
          const isActive = activeGroupId === g.id;
          return (
            <button
              key={g.id}
              type="button"
              onClick={() => openFamilyDetail(g)}
              className={`w-full min-h-[60px] px-3.5 py-2.5 rounded-2xl border bg-white text-left flex items-center justify-between gap-3 active:scale-[0.99] transition ${
                isActive ? 'border-[#0284C7]' : 'border-[#E2E8F0]'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <Icon3D name="familia" size={44} />
                <div className="min-w-0">
                  <p className="text-[15px] font-bold text-[#0F172A] truncate">{g.name}</p>
                  <p className="text-xs text-[#64748B] tabular-nums truncate">
                    {g.members.length} {g.members.length === 1 ? 'miembro' : 'miembros'} ·{' '}
                    {g.patientCount} {g.patientCount === 1 ? 'paciente' : 'pacientes'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {isActive && (
                  <span className="px-2.5 py-1 rounded-lg bg-[#F0F9FF] text-[#0284C7] text-[11px] font-extrabold">
                    Activa
                  </span>
                )}
                <ChevronRight className="w-4 h-4 text-[#64748B]" />
              </div>
            </button>
          );
        })}
      </div>

      {/* Bottom Sheet: Specific Family Detail (Modificar, Compartir, Eliminar) */}
      {openedGroup && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50">
          <div className="w-full max-w-[430px] rounded-t-3xl bg-white border-t border-[#E2E8F0] max-h-[92dvh] flex flex-col overflow-hidden pb-safe">
            <div className="w-10 h-1.5 bg-[#E2E8F0] rounded-full mx-auto mt-3 shrink-0" />

            <div className="flex items-center justify-between px-4 py-2 border-b border-[#E2E8F0] shrink-0">
              <button
                type="button"
                onClick={() => setOpenedGroupId(null)}
                className="min-h-[48px] px-2 -ml-2 rounded-xl inline-flex items-center gap-1.5 text-sm font-semibold text-[#0284C7]"
              >
                <ArrowLeft className="w-5 h-5" />
                <span>Volver</span>
              </button>
              <h3 className="text-base font-bold text-[#0F172A] truncate">
                Ficha de familia
              </h3>
              <div className="w-14" />
            </div>

            <div className="p-4 space-y-4 overflow-y-auto">
              {/* Family Summary Banner */}
              <div className="flex items-center gap-3">
                <Icon3D name="familia" size={64} />
                <div className="min-w-0 flex-1">
                  <span className="inline-block text-[11px] font-extrabold text-[#0284C7]">
                    FAMILIA ACTIVA
                  </span>
                  <h4 className="text-lg font-extrabold text-[#0F172A] truncate">
                    {openedGroup.name}
                  </h4>
                  <p className="text-xs text-[#64748B] tabular-nums">
                    {openedGroup.members.length}{' '}
                    {openedGroup.members.length === 1 ? 'miembro' : 'miembros'} ·{' '}
                    {openedGroup.patientCount}{' '}
                    {openedGroup.patientCount === 1 ? 'paciente' : 'pacientes'}
                  </p>
                </div>
              </div>

              {feedback && (
                <div
                  className={`rounded-xl px-3.5 py-2.5 text-xs font-bold border ${
                    feedback.type === 'ok'
                      ? 'bg-emerald-50 border-emerald-200 text-[#16A34A]'
                      : 'bg-red-50 border-red-200 text-[#DC2626]'
                  }`}
                >
                  {feedback.text}
                </div>
              )}

              {/* 1. Modificar nombre de la familia */}
              <form
                onSubmit={handleRenameSubmit}
                className="rounded-2xl bg-[#F8FAFC] border border-[#E2E8F0] p-3.5 space-y-2.5"
              >
                <label className="text-xs font-extrabold text-[#0F172A] inline-flex items-center gap-1.5">
                  <Edit3 className="w-3.5 h-3.5 text-[#0284C7]" />
                  <span>Modificar nombre de la familia</span>
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={renameText}
                    onChange={(e) => setRenameText(e.target.value)}
                    placeholder="Nombre de la familia"
                    className="flex-1 min-h-[48px] rounded-xl border border-[#E2E8F0] bg-white px-3.5 text-sm font-bold text-[#0F172A] focus:border-[#0284C7] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={
                      savingRename ||
                      !renameText.trim() ||
                      renameText.trim() === openedGroup.name
                    }
                    className="min-h-[48px] px-4 rounded-xl bg-[#0284C7] text-white text-xs font-bold disabled:opacity-50 inline-flex items-center justify-center gap-1.5 shrink-0"
                  >
                    {savingRename ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                    <span>Guardar</span>
                  </button>
                </div>
              </form>

              {/* 2. Compartir familia e invitar miembros */}
              <div className="rounded-2xl bg-[#F8FAFC] border border-[#E2E8F0] p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold text-[#0F172A] inline-flex items-center gap-1.5">
                    <Share2 className="w-3.5 h-3.5 text-[#0D9488]" />
                    <span>Compartir acceso familiar</span>
                  </span>
                  <span className="text-xs font-mono-code font-bold text-[#0D9488]">
                    {openedGroup.inviteCode}
                  </span>
                </div>

                <div className="rounded-xl bg-white border border-[#E2E8F0] px-3 py-2 text-xs font-mono-code text-[#0F172A] break-all select-all">
                  {inviteLink}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCopyInvite}
                    className="flex-1 min-h-[48px] px-3 rounded-xl bg-[#0284C7] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5"
                  >
                    {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                    <span>{copied ? 'Copiado' : 'Copiar'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleShareInvite}
                    className="flex-1 min-h-[48px] px-3 rounded-xl border border-[#E2E8F0] bg-white text-[#0F172A] text-xs font-bold inline-flex items-center justify-center gap-1.5"
                  >
                    <Share2 className="w-4 h-4 text-[#0D9488]" />
                    <span>Compartir</span>
                  </button>
                  <button
                    type="button"
                    disabled={regenerating}
                    onClick={handleRegenerateInvite}
                    aria-label="Renovar código"
                    className="min-h-[48px] min-w-[48px] rounded-xl border border-[#E2E8F0] bg-white text-[#64748B] flex items-center justify-center shrink-0"
                  >
                    <RefreshCw className={`w-4 h-4 ${regenerating ? 'animate-spin' : ''}`} />
                  </button>
                </div>

                {/* Members inside this family */}
                <div className="pt-2 border-t border-[#E2E8F0] space-y-1.5">
                  <p className="text-xs font-bold text-[#0F172A] inline-flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 text-[#0284C7]" />
                    <span>Miembros ({openedGroup.members.length})</span>
                  </p>
                  <ul className="divide-y divide-[#E2E8F0]">
                    {openedGroup.members.map((member) => (
                      <li
                        key={member.id}
                        className="py-2 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-[#0F172A] truncate">
                            {member.displayName || member.email}
                            {member.userId === user.uid ? ' (Tú)' : ''}
                          </p>
                          <p className="text-[11px] text-[#64748B] truncate">{member.email}</p>
                        </div>
                        <span className="text-[11px] font-bold text-[#0D9488] inline-flex items-center gap-1 shrink-0">
                          <UserCheck className="w-3.5 h-3.5" />
                          <span>Admin</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              {/* 3. Eliminar familia o salir */}
              <div className="pt-2 border-t border-[#E2E8F0] space-y-2.5">
                {confirmDelete ? (
                  <div className="rounded-2xl border border-red-200 bg-red-50 p-3.5 space-y-2.5">
                    <p className="text-xs font-bold text-[#DC2626] text-center">
                      ¿Eliminar por completo la familia «{openedGroup.name}», sus pacientes y todos
                      sus medicamentos?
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
                        disabled={deletingGroup}
                        onClick={() => handleDeleteGroup(openedGroup.id)}
                        className="flex-1 min-h-[48px] rounded-xl bg-[#DC2626] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
                      >
                        {deletingGroup ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Trash2 className="w-4 h-4" />
                        )}
                        <span>Sí, eliminar</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    {groups.length > 1 &&
                      (confirmLeave ? (
                        <div className="w-full rounded-2xl border border-[#E2E8F0] bg-[#F8FAFC] p-3 space-y-2">
                          <p className="text-xs font-semibold text-[#0F172A] text-center">
                            ¿Seguro que deseas salir de {openedGroup.name}?
                          </p>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => setConfirmLeave(false)}
                              className="flex-1 min-h-[44px] rounded-xl border border-[#E2E8F0] bg-white text-xs font-bold text-[#64748B]"
                            >
                              Cancelar
                            </button>
                            <button
                              type="button"
                              onClick={() => handleLeaveGroup(openedGroup.id)}
                              className="flex-1 min-h-[44px] rounded-xl bg-[#DC2626] text-white text-xs font-bold"
                            >
                              Salir del grupo
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmLeave(true)}
                          className="flex-1 min-h-[48px] px-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-xs font-bold text-[#64748B]"
                        >
                          Salir del grupo
                        </button>
                      ))}

                    <button
                      type="button"
                      onClick={() => setConfirmDelete(true)}
                      className="flex-1 min-h-[48px] px-3 rounded-xl border border-red-200 bg-red-50 text-xs font-bold text-[#DC2626] inline-flex items-center justify-center gap-1.5"
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>Eliminar familia</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Bottom Sheet: Create or Join a Family */}
      {addSheetOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50">
          <div className="w-full max-w-[430px] rounded-t-3xl bg-white border-t border-[#E2E8F0] max-h-[90dvh] flex flex-col overflow-hidden pb-safe">
            <div className="w-10 h-1.5 bg-[#E2E8F0] rounded-full mx-auto mt-3 shrink-0" />

            <div className="flex items-center justify-between px-4 py-2 border-b border-[#E2E8F0] shrink-0">
              <button
                type="button"
                onClick={() => setAddSheetOpen(false)}
                className="min-h-[48px] px-2 -ml-2 rounded-xl inline-flex items-center gap-1.5 text-sm font-semibold text-[#0284C7]"
              >
                <ArrowLeft className="w-5 h-5" />
                <span>Volver</span>
              </button>
              <h3 className="text-base font-bold text-[#0F172A] truncate">Añadir familia</h3>
              <div className="w-14" />
            </div>

            <div className="p-4 space-y-4 overflow-y-auto">
              {feedback && (
                <div
                  className={`rounded-xl px-3.5 py-2.5 text-xs font-bold border ${
                    feedback.type === 'ok'
                      ? 'bg-emerald-50 border-emerald-200 text-[#16A34A]'
                      : 'bg-red-50 border-red-200 text-[#DC2626]'
                  }`}
                >
                  {feedback.text}
                </div>
              )}

              <form
                onSubmit={handleCreateGroup}
                className="rounded-2xl bg-[#F8FAFC] border border-[#E2E8F0] p-3.5 space-y-2.5"
              >
                <h4 className="text-xs font-extrabold text-[#0F172A]">Crear nueva familia</h4>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newGroupName}
                    onChange={(e) => setNewGroupName(e.target.value)}
                    placeholder="Ej. Casa Abuelos"
                    className="flex-1 min-h-[48px] rounded-xl border border-[#E2E8F0] bg-white px-3.5 text-sm text-[#0F172A] focus:border-[#0284C7] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={creatingGroup || !newGroupName.trim()}
                    className="min-h-[48px] px-4 rounded-xl bg-[#0284C7] text-white text-xs font-bold disabled:opacity-50 inline-flex items-center gap-1.5 shrink-0"
                  >
                    {creatingGroup ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Plus className="w-4 h-4" />
                    )}
                    <span>Crear</span>
                  </button>
                </div>
              </form>

              <form
                onSubmit={handleJoinByCode}
                className="rounded-2xl bg-[#F8FAFC] border border-[#E2E8F0] p-3.5 space-y-2.5"
              >
                <h4 className="text-xs font-extrabold text-[#0F172A]">
                  Unirse con enlace o código de invitación
                </h4>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={joinInput}
                    onChange={(e) => setJoinInput(e.target.value)}
                    placeholder="Pega enlace o código"
                    className="flex-1 min-h-[48px] rounded-xl border border-[#E2E8F0] bg-white px-3.5 text-sm text-[#0F172A] focus:border-[#0284C7] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={joining || !joinInput.trim()}
                    className="min-h-[48px] px-4 rounded-xl bg-[#0D9488] text-white text-xs font-bold disabled:opacity-50 inline-flex items-center gap-1.5 shrink-0"
                  >
                    {joining ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Link2 className="w-4 h-4" />
                    )}
                    <span>Unirme</span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

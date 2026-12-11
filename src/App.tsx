import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  CheckCircle2,
  ChevronDown,
  FileUp,
  Loader2,
  PackagePlus,
  Plus,
  QrCode,
  RefreshCw,
  UserRound,
  X,
} from 'lucide-react';
import {
  PENDING_INVITE_STORAGE_KEY,
  authFetch,
  getInvitePreview,
  isSupabaseConfigured,
  logOut,
  missingSupabaseEnvVars,
  supabase,
  type SupabaseAuthUser,
} from './lib/supabase';
import {
  getPtuExpiryStatus,
  getTodayLocalKey,
  type PtuExpiryStatus,
} from './lib/ptuExpiry';
import { getMedicationPickupState } from './lib/pickupStatus';
import { computeLiveMedicationState } from './lib/stockMath';
import { useRealtimeGroup } from './hooks/useRealtimeGroup';
import type {
  AppTab,
  FamilyGroupSummary,
  GroupFullState,
  Medication,
  Patient,
  UserProfile,
} from './types/ptu';
import { AccountSheetModal } from './components/AccountSheetModal';
import { AddBoxModal } from './components/AddBoxModal';
import { AuthScreen } from './components/AuthScreen';
import { BarcodeScannerModal, type ScanResultPayload } from './components/BarcodeScannerModal';
import { BotiquinView } from './components/BotiquinView';
import { FamilyGroupsView } from './components/FamilyGroupsView';
import { FarmaciaView } from './components/FarmaciaView';
import { Icon3D, type Icon3DType } from './components/Icon3D';
import { MedicationFormModal } from './components/MedicationFormModal';
import { OfflineIndicator } from './components/PWAInstallButton';
import { PatientFormModal } from './components/PatientFormModal';
import { PatientsView } from './components/PatientsView';
import { PtuImportSheet } from './components/PtuImportSheet';

const STORAGE_GROUP_KEY = 'mi_ptu_active_group_id';
const STORAGE_DISMISSED_PTU_ALERTS_KEY = 'mi_ptu_dismissed_ptu_alerts_v1';
const STORAGE_NOTIFIED_PTU_ALERTS_KEY = 'mi_ptu_notified_ptu_alerts_v1';

function readAlertDateMap(storageKey: string): Record<string, string> {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

const NAV_ITEMS: Array<{ id: AppTab; label: string; icon: Icon3DType }> = [
  { id: 'botiquin', label: 'Botiquín', icon: 'botiquin' },
  { id: 'farmacia', label: 'Farmacia', icon: 'farmacia' },
  { id: 'pacientes', label: 'Pacientes', icon: 'paciente' },
  { id: 'familia', label: 'Familias', icon: 'familia' },
];

function readInitialInviteCode(): string | null {
  try {
    const url = new URL(window.location.href);
    const queryCode = url.searchParams.get('invite');
    const pathMatch = /^\/invite\/([A-Za-z0-9_-]+)/i.exec(url.pathname);
    const hashParams = new URLSearchParams(url.hash.replace(/^#/, ''));
    const hashCode = hashParams.get('invite');

    const fromUrl = (queryCode || pathMatch?.[1] || hashCode || '')
      .trim()
      .replace(/[^A-Za-z0-9]/g, '')
      .toUpperCase();

    if (fromUrl) {
      localStorage.setItem(PENDING_INVITE_STORAGE_KEY, fromUrl);
      return fromUrl;
    }

    const stored = (localStorage.getItem(PENDING_INVITE_STORAGE_KEY) || '')
      .trim()
      .replace(/[^A-Za-z0-9]/g, '')
      .toUpperCase();
    return stored || null;
  } catch {
    return null;
  }
}

export default function App() {
  const [supabaseUser, setSupabaseUser] = useState<SupabaseAuthUser | null>(null);
  const [authReady, setAuthReady] = useState(false);

  // Invite URL detection (?invite=CODE, /invite/CODE, or persisted across login/email confirmation)
  const [pendingInviteCode, setPendingInviteCode] = useState<string | null>(readInitialInviteCode);
  const [pendingInviteGroupName, setPendingInviteGroupName] = useState<string | null>(null);
  const [inviteBanner, setInviteBanner] = useState<{ code: string; name: string } | null>(null);
  const [acceptingInvite, setAcceptingInvite] = useState(false);

  // App data state
  const [dbUser, setDbUser] = useState<UserProfile | null>(null);
  const [groups, setGroups] = useState<FamilyGroupSummary[]>([]);
  const [activeGroupId, setActiveGroupId] = useState<string | null>(() =>
    localStorage.getItem(STORAGE_GROUP_KEY),
  );
  const [groupState, setGroupState] = useState<GroupFullState | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Navigation & selection state (active patient UUID or empty)
  const [activeTab, setActiveTab] = useState<AppTab>('botiquin');
  const [selectedPatientId, setSelectedPatientId] = useState<string>('');

  // Bottom Sheets state
  const [showFabMenu, setShowFabMenu] = useState(false);
  const [showProfileSheet, setShowProfileSheet] = useState(false);
  const [showScannerSheet, setShowScannerSheet] = useState(false);
  const [showPtuSheet, setShowPtuSheet] = useState(false);
  const [medFormSheet, setMedFormSheet] = useState<{
    open: boolean;
    medication: Medication | null;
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
  }>({ open: false, medication: null, prefill: null });
  const [addBoxSheet, setAddBoxSheet] = useState<{
    medication: Medication;
    batchCode?: string;
    expiryDate?: string;
    initialUnitsOverride?: number;
    fromPharmacy?: boolean;
  } | null>(null);
  const [patientModal, setPatientModal] = useState<{ open: boolean; patient: Patient | null }>({
    open: false,
    patient: null,
  });

  // First-time onboarding group creation
  const [onboardingGroupName, setOnboardingGroupName] = useState('Casa Familia');
  const [creatingFirstGroup, setCreatingFirstGroup] = useState(false);
  const [accountDeletedNotice, setAccountDeletedNotice] = useState<string | null>(null);
  const [dataWipedNotice, setDataWipedNotice] = useState<string | null>(null);

  // Live clock tick for real-time auto-discount calculations
  const [nowTick, setNowTick] = useState<Date>(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowTick(new Date());
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // Preview invite code directly via Supabase if present in URL
  useEffect(() => {
    if (!pendingInviteCode || !isSupabaseConfigured) return;
    getInvitePreview(pendingInviteCode)
      .then((group) => {
        if (group?.name) {
          setPendingInviteGroupName(group.name);
        }
      })
      .catch(() => {});
  }, [pendingInviteCode]);

  // Listen to Supabase Auth state
  useEffect(() => {
    let mounted = true;

    if (!supabase) {
      setSupabaseUser(null);
      setAuthReady(true);
      return () => {
        mounted = false;
      };
    }

    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!mounted) return;
        setSupabaseUser(data.session?.user ?? null);
        setAuthReady(true);
      })
      .catch(() => {
        if (!mounted) return;
        setSupabaseUser(null);
        setAuthReady(true);
      });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!mounted) return;
      const user = session?.user ?? null;
      setSupabaseUser(user);
      setAuthReady(true);
      if (!user) {
        setDbUser(null);
        setGroups([]);
        setGroupState(null);
      }
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);

  const loadGroupDetail = useCallback(async (groupId: string) => {
    try {
      const res = await authFetch(`/api/groups/${groupId}`);
      if (!res.ok) {
        if (res.status === 403 || res.status === 404) {
          setGroupState(null);
          return;
        }
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || 'Error al cargar el grupo familiar.');
      }
      const data = (await res.json()) as GroupFullState;
      setGroupState(data);
      setSelectedPatientId((prev) => {
        if (prev && data.patients.some((p) => p.id === prev)) return prev;
        return data.patients[0]?.id ?? '';
      });
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'No se pudo cargar el grupo.');
    }
  }, []);

  const loadMeAndGroups = useCallback(
    async (preferredGroupId?: string) => {
      setLoadingData(true);
      setLoadError(null);
      try {
        const res = await authFetch('/api/me');
        if (!res.ok) {
          const errBody = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(errBody.error || 'No se pudo cargar tu cuenta.');
        }
        const data = (await res.json()) as {
          user: UserProfile;
          groups: FamilyGroupSummary[];
        };
        setDbUser(data.user);
        setGroups(data.groups);

        const targetId =
          preferredGroupId && data.groups.some((g) => g.id === preferredGroupId)
            ? preferredGroupId
            : activeGroupId && data.groups.some((g) => g.id === activeGroupId)
              ? activeGroupId
              : data.groups[0]?.id ?? null;

        setActiveGroupId(targetId);
        if (targetId) {
          localStorage.setItem(STORAGE_GROUP_KEY, targetId);
          await loadGroupDetail(targetId);
        } else {
          localStorage.removeItem(STORAGE_GROUP_KEY);
          setSelectedPatientId('');
          setGroupState(null);
        }
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Error al sincronizar datos.');
      } finally {
        setLoadingData(false);
      }
    },
    [activeGroupId, loadGroupDetail],
  );

  const supabaseUserId = supabaseUser?.id ?? null;

  // Initial load on sign-in + invite banner (keyed by stable user ID to avoid duplicate reloads on token refresh)
  useEffect(() => {
    if (!authReady || !supabaseUserId) return;
    void loadMeAndGroups();
    if (pendingInviteCode) {
      setInviteBanner({
        code: pendingInviteCode,
        name: pendingInviteGroupName || pendingInviteCode,
      });
    }
  }, [authReady, supabaseUserId]);

  // Keep invite banner synced whenever user is signed in and a pending invite exists
  useEffect(() => {
    if (!authReady || !supabaseUserId || !pendingInviteCode) return;
    setInviteBanner((prev) => {
      const nextName = pendingInviteGroupName || pendingInviteCode;
      if (prev && prev.code === pendingInviteCode && prev.name === nextName) return prev;
      return { code: pendingInviteCode, name: nextName };
    });
  }, [authReady, supabaseUserId, pendingInviteCode, pendingInviteGroupName]);

  // Real-time sync for active family_group_id
  const handleRealtimeSync = useCallback(() => {
    if (activeGroupId) {
      void loadGroupDetail(activeGroupId);
    }
  }, [activeGroupId, loadGroupDetail]);

  useRealtimeGroup({
    familyGroupId: activeGroupId,
    enabled: !!supabaseUser && !!activeGroupId,
    onSync: handleRealtimeSync,
  });

  const handleSelectGroup = (groupId: string) => {
    setActiveGroupId(groupId);
    localStorage.setItem(STORAGE_GROUP_KEY, groupId);
    setSelectedPatientId('');
    void loadGroupDetail(groupId);
  };

  const clearInviteParam = () => {
    try {
      localStorage.removeItem(PENDING_INVITE_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    const url = new URL(window.location.href);
    url.searchParams.delete('invite');
    const cleanPath = /^\/invite\/[^/]+/i.test(url.pathname) ? '/' : url.pathname;
    window.history.replaceState({}, '', cleanPath + url.search);
    setPendingInviteCode(null);
    setPendingInviteGroupName(null);
    setInviteBanner(null);
  };

  const handleAcceptInvite = async () => {
    if (!inviteBanner) return;
    setAcceptingInvite(true);
    try {
      const res = await authFetch(
        `/api/invites/${encodeURIComponent(inviteBanner.code)}/accept`,
        { method: 'POST' },
      );
      const data = (await res.json().catch(() => ({}))) as {
        group?: { id: string };
        error?: string;
      };
      if (!res.ok || !data.group) {
        throw new Error(data.error || 'No se pudo aceptar la invitación.');
      }
      clearInviteParam();
      await loadMeAndGroups(data.group.id);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Error al aceptar la invitación.');
    } finally {
      setAcceptingInvite(false);
    }
  };

  const handleCreateFirstGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onboardingGroupName.trim()) return;
    setCreatingFirstGroup(true);
    setLoadError(null);
    try {
      const res = await authFetch('/api/groups', {
        method: 'POST',
        body: JSON.stringify({ name: onboardingGroupName.trim() }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        group?: { id: string };
        error?: string;
      };
      if (!res.ok || !data.group) {
        throw new Error(data.error || 'No se pudo crear el grupo familiar.');
      }
      await loadMeAndGroups(data.group.id);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Error al crear el grupo.');
    } finally {
      setCreatingFirstGroup(false);
    }
  };

  const defaultPatientIdForActions = useMemo(() => {
    const patients = groupState?.patients ?? [];
    if (selectedPatientId && patients.some((p) => p.id === selectedPatientId)) {
      return selectedPatientId;
    }
    return patients[0]?.id ?? '';
  }, [groupState?.patients, selectedPatientId]);

  const handleFabAction = (action: 'scan' | 'ptu' | 'manual') => {
    setShowFabMenu(false);
    if (action === 'ptu') {
      setShowPtuSheet(true);
      return;
    }
    const patients = groupState?.patients ?? [];
    if (patients.length === 0) {
      setPatientModal({ open: true, patient: null });
      return;
    }
    if (action === 'scan') {
      setShowScannerSheet(true);
    } else {
      setMedFormSheet({ open: true, medication: null, prefill: null });
    }
  };

  const handleScannerResult = ({ parsed, cima }: ScanResultPayload) => {
    setShowScannerSheet(false);
    const meds = groupState?.medications ?? [];
    const patientMeds = meds.filter(
      (m) => !defaultPatientIdForActions || m.patientId === defaultPatientIdForActions,
    );

    const normalizeText = (value: string | null | undefined) =>
      (value || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();

    // 1. Match by exact Código Nacional (CN)
    let existing: Medication | undefined;
    if (parsed.cnCode) {
      existing = patientMeds.find((m) => m.cnCode === parsed.cnCode);
    }

    // 2. Fallback match by active ingredient or medication name (helpful for PTU-imported meds without CN)
    if (!existing && (cima?.activeIngredient || cima?.name || parsed.nameHint)) {
      const scannedIngredient = normalizeText(cima?.activeIngredient);
      const scannedName = normalizeText(cima?.name || parsed.nameHint);
      const scannedFirstWord = (scannedIngredient || scannedName).split(' ')[0] || '';

      if (scannedFirstWord.length >= 4) {
        existing = patientMeds.find((m) => {
          const medName = normalizeText(m.name);
          const medIng = normalizeText(m.activeIngredient);
          if (scannedIngredient && medIng && (medIng.includes(scannedIngredient) || scannedIngredient.includes(medIng))) {
            return true;
          }
          return medName.includes(scannedFirstWord) || medIng.includes(scannedFirstWord);
        });
      }
    }

    if (existing) {
      setAddBoxSheet({
        medication: existing,
        batchCode: parsed.batchCode ?? '',
        expiryDate: parsed.expiryDate ?? '',
        initialUnitsOverride: cima?.unitsPerBox || undefined,
        fromPharmacy: activeTab === 'farmacia',
      });
      return;
    }

    setMedFormSheet({
      open: true,
      medication: null,
      prefill: {
        cnCode: cima?.cnCode || parsed.cnCode || '',
        name: cima?.name || parsed.nameHint || '',
        activeIngredient: cima?.activeIngredient || '',
        dosePerUnit: cima?.dosePerUnit || '',
        indication: cima?.indication || '',
        unitsPerBox: cima?.unitsPerBox || 30,
        batchCode: parsed.batchCode || '',
        expiryDate: parsed.expiryDate || '',
        fromScan: true,
      },
    });
  };

  const totalPharmacyPending = useMemo(() => {
    if (!groupState) return 0;
    return groupState.medications.filter((m) => {
      const live = computeLiveMedicationState(m, nowTick);
      return getMedicationPickupState(m, live, nowTick).shouldShowInPharmacy;
    }).length;
  }, [groupState, nowTick]);

  const [dismissedPtuAlerts, setDismissedPtuAlerts] = useState<Record<string, string>>(() =>
    readAlertDateMap(STORAGE_DISMISSED_PTU_ALERTS_KEY),
  );

  const todayKey = useMemo(() => getTodayLocalKey(nowTick), [nowTick]);

  const activePtuAlerts = useMemo(() => {
    const patients = groupState?.patients ?? [];
    return patients
      .map((patient) => ({
        patient,
        status: getPtuExpiryStatus(patient, nowTick),
      }))
      .filter(
        (item): item is { patient: Patient; status: PtuExpiryStatus } =>
          item.status !== null && item.status.shouldAlert,
      )
      .sort((a, b) => a.status.daysUntilExpiry - b.status.daysUntilExpiry);
  }, [groupState?.patients, nowTick]);

  const visiblePtuAlerts = useMemo(() => {
    return activePtuAlerts.filter(({ patient, status }) => {
      const alertKey = `${patient.id}:${status.expiryDate}`;
      return dismissedPtuAlerts[alertKey] !== todayKey;
    });
  }, [activePtuAlerts, dismissedPtuAlerts, todayKey]);

  const hasUrgentPtuAlert = useMemo(
    () =>
      activePtuAlerts.some(
        ({ status }) => status.severity === 'expired' || status.severity === 'urgent',
      ),
    [activePtuAlerts],
  );

  const handleDismissPtuAlertToday = (patientId: string, expiryDate: string) => {
    const alertKey = `${patientId}:${expiryDate}`;
    setDismissedPtuAlerts((prev) => {
      const next = { ...prev, [alertKey]: todayKey };
      try {
        localStorage.setItem(STORAGE_DISMISSED_PTU_ALERTS_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  // Trigger at most one native device notification per patient/day if permission was granted
  useEffect(() => {
    if (
      activePtuAlerts.length === 0 ||
      typeof window === 'undefined' ||
      !('Notification' in window) ||
      Notification.permission !== 'granted'
    ) {
      return;
    }

    const notifiedMap = readAlertDateMap(STORAGE_NOTIFIED_PTU_ALERTS_KEY);
    let updated = false;

    for (const { patient, status } of activePtuAlerts) {
      const alertKey = `${patient.id}:${status.expiryDate}`;
      if (notifiedMap[alertKey] === todayKey) continue;

      try {
        new Notification(`Caducidad de PTU · ${patient.name}`, {
          body: `${status.shortLabel} (caduca el ${status.formattedExpiryDate}).`,
          tag: `ptu-expiry-${patient.id}`,
        });
        notifiedMap[alertKey] = todayKey;
        updated = true;
      } catch {
        // Some mobile browsers require ServiceWorkerRegistration.showNotification
      }
    }

    if (updated) {
      try {
        localStorage.setItem(STORAGE_NOTIFIED_PTU_ALERTS_KEY, JSON.stringify(notifiedMap));
      } catch {
        // Ignore storage errors
      }
    }
  }, [activePtuAlerts, todayKey]);

  const liveEditingMedication = useMemo(() => {
    if (!medFormSheet.medication) return null;
    return (
      groupState?.medications.find((m) => m.id === medFormSheet.medication!.id) ??
      medFormSheet.medication
    );
  }, [groupState?.medications, medFormSheet.medication]);

  const liveAddBoxMedication = useMemo(() => {
    if (!addBoxSheet) return null;
    return (
      groupState?.medications.find((m) => m.id === addBoxSheet.medication.id) ??
      addBoxSheet.medication
    );
  }, [groupState?.medications, addBoxSheet]);

  // Missing Supabase environment variables warning
  if (!isSupabaseConfigured) {
    return (
      <div className="min-h-[100dvh] w-full bg-[#E2E8F0] flex justify-center">
        <div className="w-full max-w-[430px] min-h-[100dvh] bg-[#F8FAFC] flex flex-col justify-center px-5 py-6 border-x border-[#E2E8F0]">
          <div className="rounded-2xl bg-white border border-[#DC2626] p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-red-50 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5 text-[#DC2626]" />
              </div>
              <div className="min-w-0">
                <h1 className="text-base font-extrabold text-[#0F172A]">
                  Falta configurar Supabase
                </h1>
                <p className="text-xs text-[#64748B] mt-1">
                  No se puede iniciar la aplicación porque faltan una o más variables de entorno
                  obligatorias de Supabase:
                </p>
              </div>
            </div>

            <div className="rounded-xl bg-red-50 border border-red-200 p-3 space-y-1.5">
              {missingSupabaseEnvVars.map((varName) => (
                <div
                  key={varName}
                  className="text-xs font-mono-code font-bold text-[#DC2626] flex items-center gap-2"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-[#DC2626] shrink-0" />
                  <span>{varName} está vacía o no definida</span>
                </div>
              ))}
            </div>

            <p className="text-xs text-[#64748B] leading-relaxed">
              Define <span className="font-mono-code font-semibold text-[#0F172A]">VITE_SUPABASE_URL</span>{' '}
              y <span className="font-mono-code font-semibold text-[#0F172A]">VITE_SUPABASE_ANON_KEY</span>{' '}
              en tus variables de entorno (o archivo <span className="font-mono-code font-semibold text-[#0F172A]">.env</span>)
              y vuelve a recargar o desplegar la aplicación.
            </p>
          </div>
        </div>
      </div>
    );
  }

  // Loading auth
  if (!authReady) {
    return (
      <div className="min-h-[100dvh] w-full bg-[#E2E8F0] flex justify-center">
        <div className="w-full max-w-[430px] min-h-[100dvh] bg-[#F8FAFC] flex items-center justify-center">
          <Loader2 className="w-8 h-8 text-[#0284C7] animate-spin" />
        </div>
      </div>
    );
  }

  // Unauthenticated
  if (!supabaseUser) {
    return (
      <>
        <AuthScreen
          pendingInviteCode={pendingInviteCode}
          pendingInviteGroupName={pendingInviteGroupName}
          initialNotice={accountDeletedNotice}
        />
        <OfflineIndicator />
      </>
    );
  }

  // Loading initial user data
  if (loadingData && !dbUser) {
    return (
      <div className="min-h-[100dvh] w-full bg-[#E2E8F0] flex justify-center">
        <div className="w-full max-w-[430px] min-h-[100dvh] bg-[#F8FAFC] flex flex-col items-center justify-center gap-3">
          <Loader2 className="w-8 h-8 text-[#0284C7] animate-spin" />
          <p className="text-sm font-medium text-[#64748B]">Cargando tu botiquín familiar...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-[100dvh] w-full bg-[#E2E8F0] flex justify-center">
      {/* Strict Mobile-Only App Shell (max-w-[430px]) */}
      <div className="w-full max-w-[430px] min-h-[100dvh] bg-[#F8FAFC] flex flex-col relative border-x border-[#E2E8F0]">
        {/* Top Header */}
        <header className="sticky top-0 z-30 h-[68px] bg-white border-b border-[#E2E8F0] px-3 flex items-center justify-between gap-2 shrink-0">
          {/* Left: Larger Logo + Active Family Group Quick Selector */}
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setActiveTab('botiquin')}
              aria-label="Ir a Botiquín"
              className="min-h-[54px] min-w-[54px] flex items-center justify-center shrink-0"
            >
              <Icon3D name="logo" size={54} className="rounded-xl" />
            </button>

            {groups.length > 0 ? (
              <div className="relative min-w-0 flex-1 max-w-[235px]">
                <select
                  aria-label="Seleccionar grupo familiar"
                  value={activeGroupId || ''}
                  onChange={(e) => handleSelectGroup(e.target.value)}
                  className="appearance-none w-full min-h-[44px] pl-3 pr-7 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-xs font-extrabold text-[#0F172A] truncate cursor-pointer focus:border-[#0284C7] focus:outline-none"
                >
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-4 h-4 text-[#64748B] absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
            ) : (
              <span className="text-base font-extrabold text-[#0F172A] truncate">Mi PTU</span>
            )}
          </div>

          {/* Right: Single Discreet Profile / Logout Button */}
          <button
            type="button"
            onClick={() => setShowProfileSheet(true)}
            aria-label="Perfil y cerrar sesión"
            className="min-h-[44px] min-w-[44px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A] flex items-center justify-center shrink-0"
          >
            <UserRound className="w-4 h-4 text-[#0284C7]" />
          </button>
        </header>

        {/* Scrollable Single-Column Main Body */}
        <main className="flex-1 px-4 pt-4 pb-40 space-y-4">
          {/* Confirmation banner after wiping all account data */}
          {dataWipedNotice && (
            <div className="rounded-[16px] bg-emerald-50 border border-emerald-200 p-3.5 flex items-start justify-between gap-2.5">
              <div className="flex items-start gap-2.5">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                <p className="text-xs font-semibold text-emerald-900 leading-relaxed">
                  {dataWipedNotice}
                </p>
              </div>
              <button
                type="button"
                aria-label="Cerrar aviso"
                onClick={() => setDataWipedNotice(null)}
                className="text-emerald-700 p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Pending Invite Acceptance Banner */}
          {inviteBanner && (
            <div className="rounded-[16px] bg-white border border-[#0D9488] p-4 space-y-3">
              <div>
                <p className="text-xs font-bold text-[#0D9488]">Invitación pendiente</p>
                <p className="text-sm font-bold text-[#0F172A]">
                  ¿Unirte al grupo «{inviteBanner.name}»?
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={clearInviteParam}
                  className="flex-1 min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A] text-xs font-bold"
                >
                  Ignorar
                </button>
                <button
                  type="button"
                  disabled={acceptingInvite}
                  onClick={handleAcceptInvite}
                  className="flex-1 min-h-[48px] rounded-xl bg-[#0D9488] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5"
                >
                  {acceptingInvite && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>Aceptar</span>
                </button>
              </div>
            </div>
          )}

          {loadError && (
            <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs font-semibold text-[#DC2626]">
              <span className="min-w-0 flex-1">{loadError}</span>
              <button
                type="button"
                onClick={() => void loadMeAndGroups(activeGroupId ?? undefined)}
                className="min-h-[36px] px-2.5 rounded-lg bg-white border border-red-200 text-[#DC2626] font-bold inline-flex items-center gap-1 shrink-0"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Reintentar</span>
              </button>
            </div>
          )}

          {/* First-Time Onboarding: Create First Family Group (only when user profile actually loaded) */}
          {groups.length === 0 && !dbUser && loadError ? (
            <div className="rounded-[16px] bg-white border border-[#E2E8F0] p-5 text-center space-y-3 mt-2">
              <AlertTriangle className="w-8 h-8 text-[#DC2626] mx-auto" />
              <div className="space-y-1">
                <h1 className="text-base font-extrabold text-[#0F172A]">
                  No se pudieron cargar tus datos
                </h1>
                <p className="text-xs text-[#64748B] leading-relaxed">
                  Comprueba tu conexión o las políticas RLS de Supabase y vuelve a intentarlo.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void loadMeAndGroups()}
                disabled={loadingData}
                className="w-full min-h-[48px] rounded-xl bg-[#0284C7] text-white text-sm font-bold inline-flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {loadingData ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <RefreshCw className="w-4 h-4" />
                )}
                <span>Reintentar conexión</span>
              </button>
            </div>
          ) : groups.length === 0 ? (
            <div className="rounded-[16px] bg-white border border-[#E2E8F0] p-5 space-y-4 mt-2">
              <div className="flex items-center gap-3.5">
                <Icon3D name="familia" size={80} />
                <div>
                  <h1 className="text-base font-extrabold text-[#0F172A]">
                    Crea tu grupo familiar
                  </h1>
                  <p className="text-xs text-[#64748B] mt-0.5">
                    Añade pacientes e invita a otros familiares con un enlace.
                  </p>
                </div>
              </div>

              <form onSubmit={handleCreateFirstGroup} className="space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">
                    Nombre del grupo
                  </label>
                  <input
                    type="text"
                    required
                    value={onboardingGroupName}
                    onChange={(e) => setOnboardingGroupName(e.target.value)}
                    placeholder="Ej. Casa Abuelos"
                    className="w-full min-h-[48px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 text-sm text-[#0F172A] focus:bg-white focus:border-[#0284C7] focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={creatingFirstGroup}
                  className="w-full min-h-[52px] rounded-xl bg-[#0284C7] text-white text-sm font-bold inline-flex items-center justify-center gap-2"
                >
                  {creatingFirstGroup ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Plus className="w-4 h-4" />
                  )}
                  <span>Crear grupo y empezar</span>
                </button>
              </form>
            </div>
          ) : (
            <>
              {/* Active PTU Expiry Alert Banner */}
              {visiblePtuAlerts.length > 0 && (
                <section
                  aria-label="Avisos de caducidad de PTU"
                  className={`rounded-[16px] border p-3.5 space-y-2.5 ${
                    visiblePtuAlerts.some(
                      ({ status }) =>
                        status.severity === 'expired' || status.severity === 'urgent',
                    )
                      ? 'bg-red-50 border-red-200'
                      : 'bg-amber-50 border-amber-200'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <Bell
                      className={`w-4 h-4 shrink-0 ${
                        visiblePtuAlerts.some(
                          ({ status }) =>
                            status.severity === 'expired' || status.severity === 'urgent',
                        )
                          ? 'text-[#DC2626]'
                          : 'text-[#B45309]'
                      }`}
                    />
                    <p
                      className={`text-xs font-extrabold ${
                        visiblePtuAlerts.some(
                          ({ status }) =>
                            status.severity === 'expired' || status.severity === 'urgent',
                        )
                          ? 'text-[#DC2626]'
                          : 'text-[#B45309]'
                      }`}
                    >
                      {visiblePtuAlerts.length === 1
                        ? 'Aviso de caducidad de PTU'
                        : `${visiblePtuAlerts.length} avisos de caducidad de PTU`}
                    </p>
                  </div>

                  <div className="space-y-2">
                    {visiblePtuAlerts.map(({ patient, status }) => {
                      const urgent =
                        status.severity === 'expired' || status.severity === 'urgent';
                      return (
                        <div
                          key={patient.id}
                          className="rounded-xl bg-white/90 border border-white px-3 py-2.5 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-extrabold text-[#0F172A] truncate">
                              {patient.name}
                            </p>
                            <p
                              className={`text-xs font-bold tabular-nums ${
                                urgent ? 'text-[#DC2626]' : 'text-[#B45309]'
                              }`}
                            >
                              {status.shortLabel}
                            </p>
                            <p className="text-[11px] text-[#64748B] tabular-nums">
                              Caducidad: {status.formattedExpiryDate}
                            </p>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => setPatientModal({ open: true, patient })}
                              className={`min-h-[38px] px-3 rounded-lg text-xs font-bold text-white ${
                                urgent ? 'bg-[#DC2626]' : 'bg-[#D97706]'
                              }`}
                            >
                              Actualizar
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                handleDismissPtuAlertToday(patient.id, status.expiryDate)
                              }
                              aria-label={`Posponer aviso de ${patient.name} hasta mañana`}
                              title="Ocultar hoy"
                              className="min-h-[38px] min-w-[38px] rounded-lg border border-[#E2E8F0] bg-white text-[#64748B] flex items-center justify-center"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {activeTab === 'botiquin' && (
                <BotiquinView
                  patients={groupState?.patients ?? []}
                  medications={groupState?.medications ?? []}
                  selectedPatientId={selectedPatientId}
                  onSelectPatient={setSelectedPatientId}
                  onAddPatient={() => setPatientModal({ open: true, patient: null })}
                  onOpenAddBox={(med) => setAddBoxSheet({ medication: med })}
                  onOpenEditMed={(med) =>
                    setMedFormSheet({ open: true, medication: med, prefill: null })
                  }
                  onOpenScanBox={() => handleFabAction('scan')}
                  onRefresh={() => {
                    if (activeGroupId) void loadGroupDetail(activeGroupId);
                  }}
                  nowTick={nowTick}
                />
              )}

              {activeTab === 'farmacia' && (
                <FarmaciaView
                  patients={groupState?.patients ?? []}
                  medications={groupState?.medications ?? []}
                  selectedPatientId={selectedPatientId}
                  onSelectPatient={setSelectedPatientId}
                  onEditPatient={(p) => setPatientModal({ open: true, patient: p })}
                  onAddPatient={() => setPatientModal({ open: true, patient: null })}
                  onOpenAddBox={(med) => setAddBoxSheet({ medication: med, fromPharmacy: true })}
                  onOpenScanBox={() => handleFabAction('scan')}
                  onRefresh={() => {
                    if (activeGroupId) void loadGroupDetail(activeGroupId);
                  }}
                  nowTick={nowTick}
                />
              )}

              {activeTab === 'pacientes' && (
                <PatientsView
                  patients={groupState?.patients ?? []}
                  medications={groupState?.medications ?? []}
                  onAddPatient={() => setPatientModal({ open: true, patient: null })}
                  onEditPatient={(p) => setPatientModal({ open: true, patient: p })}
                  onOpenBotiquin={(pid) => {
                    setSelectedPatientId(pid);
                    setActiveTab('botiquin');
                  }}
                  onOpenFarmacia={(pid) => {
                    setSelectedPatientId(pid);
                    setActiveTab('farmacia');
                  }}
                  nowTick={nowTick}
                />
              )}

              {activeTab === 'familia' && dbUser && (
                <FamilyGroupsView
                  user={dbUser}
                  groups={groups}
                  activeGroupState={groupState}
                  onSelectGroup={handleSelectGroup}
                  onReloadAll={(selectId) => void loadMeAndGroups(selectId)}
                />
              )}
            </>
          )}
        </main>

        {/* Single Floating Action Button (FAB 56x56) above bottom bar (Botiquín only) */}
        {groups.length > 0 && activeTab === 'botiquin' && (
          <div className="fixed bottom-[104px] left-1/2 -translate-x-1/2 w-full max-w-[430px] pointer-events-none z-30 flex justify-end px-4">
            <button
              type="button"
              onClick={() => setShowFabMenu(true)}
              aria-label="Añadir medicamento"
              className="pointer-events-auto h-[56px] w-[56px] rounded-2xl bg-[#0284C7] text-white flex items-center justify-center border border-[#0284C7] active:scale-95 transition"
            >
              <Plus className="w-7 h-7" strokeWidth={2.5} />
            </button>
          </div>
        )}

        {/* Fixed Bottom Navigation Bar (92px height + safe-area) */}
        {groups.length > 0 && (
          <nav
            aria-label="Navegación inferior"
            className="fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-[430px] z-40 bg-white border-t border-[#E2E8F0] pb-[env(safe-area-inset-bottom)]"
          >
            <div className="grid grid-cols-4 items-center h-[92px] px-1">
              {NAV_ITEMS.map((item) => {
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveTab(item.id)}
                    className={`relative flex flex-col items-center justify-center h-full min-h-[48px] transition ${
                      active ? 'text-[#0284C7]' : 'text-[#64748B]'
                    }`}
                  >
                    <Icon3D name={item.icon} size={56} />
                    <span
                      className={`text-xs tracking-tight mt-0.5 whitespace-nowrap ${
                        active ? 'font-extrabold text-[#0284C7]' : 'font-semibold text-[#64748B]'
                      }`}
                    >
                      {item.label}
                    </span>
                    {item.id === 'farmacia' && totalPharmacyPending > 0 && (
                      <span className="absolute top-1.5 right-3 min-w-[22px] h-[22px] px-1 rounded-full bg-[#DC2626] text-white text-[11px] font-extrabold flex items-center justify-center tabular-nums">
                        {totalPharmacyPending}
                      </span>
                    )}
                    {item.id === 'pacientes' && activePtuAlerts.length > 0 && (
                      <span
                        className={`absolute top-1.5 right-3 min-w-[22px] h-[22px] px-1 rounded-full text-white text-[11px] font-extrabold flex items-center justify-center tabular-nums ${
                          hasUrgentPtuAlert ? 'bg-[#DC2626]' : 'bg-[#D97706]'
                        }`}
                      >
                        {activePtuAlerts.length}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </nav>
        )}

        {/* FAB Quick Menu Bottom Sheet (Escanear caja, Importar PTU, Manual) */}
        {showFabMenu && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50">
            <div className="w-full max-w-[430px] rounded-t-3xl bg-white border-t border-[#E2E8F0] p-4 space-y-3 pb-safe">
              <div className="w-10 h-1.5 bg-[#E2E8F0] rounded-full mx-auto" />
              <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2">
                <button
                  type="button"
                  onClick={() => setShowFabMenu(false)}
                  className="min-h-[48px] px-2 -ml-2 rounded-xl inline-flex items-center gap-1.5 text-sm font-semibold text-[#0284C7]"
                >
                  <ArrowLeft className="w-5 h-5" />
                  <span>Volver</span>
                </button>
                <h3 className="text-base font-bold text-[#0F172A]">Añadir medicamento</h3>
                <div className="w-14" />
              </div>

              <div className="space-y-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => handleFabAction('scan')}
                  className="w-full min-h-[56px] px-4 rounded-2xl border border-[#E2E8F0] bg-[#F8FAFC] text-left flex items-center gap-3.5 active:scale-[0.99] transition"
                >
                  <div className="h-11 w-11 rounded-xl bg-[#E0F2FE] text-[#0284C7] flex items-center justify-center shrink-0">
                    <QrCode className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="text-sm font-bold text-[#0F172A]">
                      Escanear QR o código de barras
                    </p>
                    <p className="text-xs text-[#64748B]">
                      Código de barras (EAN-13), QR o DataMatrix para registrar stock
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => handleFabAction('ptu')}
                  className="w-full min-h-[56px] px-4 rounded-2xl border border-[#E2E8F0] bg-[#F8FAFC] text-left flex items-center gap-3.5 active:scale-[0.99] transition"
                >
                  <div className="h-11 w-11 rounded-xl bg-[#CCFBF1] text-[#0D9488] flex items-center justify-center shrink-0">
                    <FileUp className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="text-sm font-bold text-[#0F172A]">Importar PTU</p>
                    <p className="text-xs text-[#64748B]">
                      Extrae medicamentos y horarios desde foto o PDF
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => handleFabAction('manual')}
                  className="w-full min-h-[56px] px-4 rounded-2xl border border-[#E2E8F0] bg-[#F8FAFC] text-left flex items-center gap-3.5 active:scale-[0.99] transition"
                >
                  <div className="h-11 w-11 rounded-xl bg-[#E0F2FE] text-[#0284C7] flex items-center justify-center shrink-0">
                    <PackagePlus className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="text-sm font-bold text-[#0F172A]">Manual</p>
                    <p className="text-xs text-[#64748B]">
                      Busca en CIMA por nombre o escribe la pauta
                    </p>
                  </div>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Profile, Logout & Privacy/Account Deletion Bottom Sheet */}
        {showProfileSheet && supabaseUser && (
          <AccountSheetModal
            displayName={
              dbUser?.displayName ||
              (supabaseUser.user_metadata?.full_name as string | undefined) ||
              (supabaseUser.user_metadata?.name as string | undefined) ||
              supabaseUser.email?.split('@')[0] ||
              'Usuario'
            }
            email={dbUser?.email || supabaseUser.email || ''}
            groupCount={groups.length}
            patientCount={groupState?.patients.length ?? 0}
            onClose={() => setShowProfileSheet(false)}
            onLogOut={() => {
              setShowProfileSheet(false);
              setAccountDeletedNotice(null);
              void logOut();
            }}
            onDataWiped={() => {
              setShowProfileSheet(false);
              setGroups([]);
              setActiveGroupId(null);
              setGroupState(null);
              setSelectedPatientId('');
              setPendingInviteCode(null);
              setPendingInviteGroupName(null);
              setInviteBanner(null);
              setActiveTab('botiquin');
              setDataWipedNotice(
                'Se han borrado todos tus datos almacenados (familias, pacientes, medicamentos, cajas y caché local).',
              );
              void loadMeAndGroups();
            }}
            onAccountDeleted={() => {
              setShowProfileSheet(false);
              setDbUser(null);
              setGroups([]);
              setActiveGroupId(null);
              setGroupState(null);
              setSelectedPatientId('');
              setPendingInviteCode(null);
              setPendingInviteGroupName(null);
              setInviteBanner(null);
              setDataWipedNotice(null);
              setAccountDeletedNotice(
                'Tu cuenta y todos tus datos han sido eliminados definitivamente.',
              );
              setSupabaseUser(null);
            }}
          />
        )}

        {/* Barcode Scanner Bottom Sheet */}
        {showScannerSheet && (
          <BarcodeScannerModal
            onClose={() => setShowScannerSheet(false)}
            onResult={handleScannerResult}
          />
        )}

        {/* PTU Import Bottom Sheet */}
        {showPtuSheet && activeGroupId && (
          <PtuImportSheet
            familyGroupId={activeGroupId}
            patients={groupState?.patients ?? []}
            initialPatientId={defaultPatientIdForActions}
            onSaved={(savedPatientId) => {
              if (savedPatientId) setSelectedPatientId(savedPatientId);
              void loadMeAndGroups(activeGroupId);
              setActiveTab('botiquin');
            }}
            onClose={() => setShowPtuSheet(false)}
          />
        )}

        {/* Medication Create / Edit Bottom Sheet */}
        {medFormSheet.open && (
          <MedicationFormModal
            patients={groupState?.patients ?? []}
            initialPatientId={defaultPatientIdForActions}
            medication={liveEditingMedication}
            prefill={medFormSheet.prefill}
            onSaved={() => {
              if (activeGroupId) void loadGroupDetail(activeGroupId);
            }}
            onClose={() =>
              setMedFormSheet({ open: false, medication: null, prefill: null })
            }
          />
        )}

        {/* Add Box Bottom Sheet */}
        {addBoxSheet && liveAddBoxMedication && (
          <AddBoxModal
            medication={liveAddBoxMedication}
            initialBatchCode={addBoxSheet.batchCode}
            initialExpiryDate={addBoxSheet.expiryDate}
            initialUnitsOverride={addBoxSheet.initialUnitsOverride}
            fromPharmacy={addBoxSheet.fromPharmacy}
            onSaved={() => {
              if (activeGroupId) void loadGroupDetail(activeGroupId);
            }}
            onClose={() => setAddBoxSheet(null)}
          />
        )}

        {/* Patient Create / Edit Bottom Sheet */}
        {patientModal.open && activeGroupId && (
          <PatientFormModal
            familyGroupId={activeGroupId}
            patient={patientModal.patient}
            onSaved={(newPatientId) => {
              if (newPatientId) setSelectedPatientId(newPatientId);
              void loadMeAndGroups(activeGroupId);
            }}
            onClose={() => setPatientModal({ open: false, patient: null })}
          />
        )}

        <OfflineIndicator />
      </div>
    </div>
  );
}

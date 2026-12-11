import {
  createClient,
  type SupabaseClient,
  type User as SupabaseAuthUser,
} from '@supabase/supabase-js';
import {
  calculateDailyDose,
  calculateElapsedScheduledUnits,
  roundUnits,
  sortBoxesFEFO,
} from './stockMath';
import type {
  FamilyGroupSummary,
  FamilyMember,
  GroupFullState,
  Medication,
  MedicationBox,
  Patient,
  ScheduleTime,
  UserProfile,
} from '../types/ptu';

const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL || '').trim();
const supabaseAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();

export const missingSupabaseEnvVars: string[] = [
  ...(!supabaseUrl ? ['VITE_SUPABASE_URL'] : []),
  ...(!supabaseAnonKey ? ['VITE_SUPABASE_ANON_KEY'] : []),
];

export const isSupabaseConfigured = missingSupabaseEnvVars.length === 0;

if (!isSupabaseConfigured) {
  console.error(
    `[Supabase] Faltan variables de entorno obligatorias: ${missingSupabaseEnvVars.join(', ')}. Configura VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY.`,
  );
}

const memoryStorage = new Map<string, string>();

const safeStorage = {
  getItem(key: string): string | null {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return memoryStorage.get(key) ?? null;
    }
  },
  setItem(key: string, value: string): void {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      memoryStorage.set(key, value);
    }
  },
  removeItem(key: string): void {
    try {
      window.localStorage.removeItem(key);
    } catch {
      memoryStorage.delete(key);
    }
  },
};

const lockQueues = new Map<string, Promise<unknown>>();

async function inProcessLock<R>(
  name: string,
  _acquireTimeout: number,
  fn: () => Promise<R>,
): Promise<R> {
  const prev = lockQueues.get(name) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(() => fn());
  lockQueues.set(
    name,
    next.finally(() => {
      if (lockQueues.get(name) === next) {
        lockQueues.delete(name);
      }
    }),
  );
  return next;
}

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        flowType: 'pkce',
        storage: typeof window !== 'undefined' ? safeStorage : undefined,
        lock: inProcessLock,
      },
    })
  : null;

export type { SupabaseAuthUser };

export class AuthFriendlyError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = 'AuthFriendlyError';
    this.code = code;
  }
}

function requireSupabase(): SupabaseClient {
  if (!supabase) {
    throw new AuthFriendlyError(
      `Falta configurar las variables de entorno de Supabase: ${missingSupabaseEnvVars.join(', ')}.`,
      'missing_env',
    );
  }
  return supabase;
}

export function translateSupabaseAuthError(rawMessage: string): AuthFriendlyError {
  const lower = rawMessage.toLowerCase();

  if (lower.includes('email not confirmed')) {
    return new AuthFriendlyError(
      'Tu correo aún no ha sido confirmado. Revisa tu bandeja de entrada (o spam) y pulsa el enlace de confirmación, o desactiva «Confirm email» en Supabase (Authentication → Providers → Email).',
      'email_not_confirmed',
    );
  }
  if (lower.includes('invalid login credentials')) {
    return new AuthFriendlyError(
      'Correo o contraseña incorrectos. Si aún no tienes cuenta en este proyecto de Supabase, entra primero en «Crear cuenta».',
      'invalid_credentials',
    );
  }
  if (lower.includes('user already registered')) {
    return new AuthFriendlyError(
      'Este correo ya está registrado. Cambia a la pestaña «Iniciar sesión» para entrar.',
      'user_already_exists',
    );
  }
  if (lower.includes('rate limit') || lower.includes('over_email_send_rate_limit')) {
    return new AuthFriendlyError(
      'Supabase ha limitado temporalmente el envío de correos. Espera unos minutos o desactiva «Confirm email» en Authentication → Providers → Email.',
      'rate_limit',
    );
  }
  if (lower.includes('signups not allowed')) {
    return new AuthFriendlyError(
      'El registro de nuevos usuarios está desactivado en tu proyecto de Supabase.',
      'signups_disabled',
    );
  }
  if (lower.includes('password should be at least')) {
    return new AuthFriendlyError(
      'La contraseña debe tener al menos 6 caracteres.',
      'weak_password',
    );
  }
  if (lower.includes('failed to fetch') || lower.includes('networkerror')) {
    return new AuthFriendlyError(
      'No se pudo conectar con Supabase. Comprueba tu conexión o la variable VITE_SUPABASE_URL.',
      'network_error',
    );
  }

  return new AuthFriendlyError(rawMessage || 'No se pudo completar la autenticación.');
}

export async function signInWithEmail(email: string, password: string) {
  const client = requireSupabase();
  const { data, error } = await client.auth.signInWithPassword({
    email: email.trim(),
    password,
  });
  if (error) throw translateSupabaseAuthError(error.message);
  return data;
}

export const PENDING_INVITE_STORAGE_KEY = 'mi_ptu_pending_invite_code';

function buildAuthRedirectUrl(inviteCode?: string | null): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const code = (
    inviteCode ||
    new URLSearchParams(window.location.search).get('invite') ||
    window.localStorage.getItem(PENDING_INVITE_STORAGE_KEY) ||
    ''
  )
    .trim()
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase();

  return code
    ? `${window.location.origin}/?invite=${encodeURIComponent(code)}`
    : window.location.origin;
}

function isMissingRpcFunctionError(
  error: { code?: string; message?: string } | null | undefined,
): boolean {
  if (!error) return false;
  if (error.code === 'PGRST202' || error.code === '42883') return true;
  const msg = String(error.message || '');
  return /could not find the function|function .* does not exist/i.test(msg);
}

export async function signUpWithEmail(
  email: string,
  password: string,
  displayName: string,
  inviteCode?: string | null,
) {
  const client = requireSupabase();
  const { data, error } = await client.auth.signUp({
    email: email.trim(),
    password,
    options: {
      emailRedirectTo: buildAuthRedirectUrl(inviteCode),
      data: {
        full_name: displayName.trim(),
        name: displayName.trim(),
      },
    },
  });
  if (error) throw translateSupabaseAuthError(error.message);

  // Supabase returns a user with empty identities array when the email already exists
  // and email confirmation is enabled (anti-enumeration behavior).
  if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
    throw new AuthFriendlyError(
      'Este correo ya está registrado. Cambia a «Iniciar sesión» para acceder.',
      'user_already_exists',
    );
  }

  return data;
}

export async function resendConfirmationEmail(email: string, inviteCode?: string | null) {
  const client = requireSupabase();
  const { error } = await client.auth.resend({
    type: 'signup',
    email: email.trim(),
    options: {
      emailRedirectTo: buildAuthRedirectUrl(inviteCode),
    },
  });
  if (error) throw translateSupabaseAuthError(error.message);
}

export async function clearAllLocalAppStorage(options?: {
  includeAuth?: boolean;
}): Promise<void> {
  const includeAuth = options?.includeAuth ?? false;

  if (includeAuth && supabase) {
    try {
      await supabase.auth.signOut({ scope: 'local' });
    } catch {
      // Ignore signOut errors if auth user was already deleted server-side
    }
  }

  if (typeof window !== 'undefined') {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (!key) continue;
        if (key.startsWith('mi_ptu_') || (includeAuth && key.startsWith('sb-'))) {
          keysToRemove.push(key);
        }
      }
      for (const key of keysToRemove) {
        window.localStorage.removeItem(key);
      }
    } catch {
      // Ignore storage errors
    }

    try {
      const sessionKeys: string[] = [];
      for (let i = 0; i < window.sessionStorage.length; i += 1) {
        const key = window.sessionStorage.key(i);
        if (!key) continue;
        if (key.startsWith('mi_ptu_') || (includeAuth && key.startsWith('sb-'))) {
          sessionKeys.push(key);
        }
      }
      for (const key of sessionKeys) {
        window.sessionStorage.removeItem(key);
      }
    } catch {
      // Ignore storage errors
    }

    if ('caches' in window) {
      try {
        const cacheNames = await window.caches.keys();
        await Promise.all(cacheNames.map((name) => window.caches.delete(name)));
      } catch {
        // Ignore cache cleanup errors
      }
    }
  }
}

export async function logOut() {
  if (!supabase) return;
  await supabase.auth.signOut();
}

export async function getIdToken(): Promise<string> {
  const client = requireSupabase();
  const { data } = await client.auth.getSession();
  const token = data.session?.access_token;
  if (!token) {
    throw new Error('Debes iniciar sesión para continuar.');
  }
  return token;
}

export async function getInvitePreview(
  code: string,
): Promise<{ id: string; name: string; inviteCode: string } | null> {
  if (!supabase) return null;
  const normalized = code
    .trim()
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase();
  if (!normalized) return null;

  // Prefer SECURITY DEFINER RPC so non-members can preview the group name safely under RLS
  const { data: rpcData, error: rpcErr } = await supabase.rpc('preview_family_invite', {
    p_invite_code: normalized,
  });

  if (!rpcErr && rpcData) {
    const row = Array.isArray(rpcData)
      ? (rpcData[0] as Record<string, unknown> | undefined)
      : (rpcData as Record<string, unknown>);
    if (row && row.id) {
      return {
        id: String(row.id),
        name: String(row.name || ''),
        inviteCode: String(row.invite_code || normalized),
      };
    }
    return null;
  }

  if (rpcErr && !isMissingRpcFunctionError(rpcErr)) {
    return null;
  }

  const { data: grp } = await supabase
    .from('family_groups')
    .select('id, name, invite_code')
    .eq('invite_code', normalized)
    .maybeSingle();
  if (!grp) return null;
  return {
    id: String(grp.id),
    name: String(grp.name || ''),
    inviteCode: String(grp.invite_code || ''),
  };
}

function generateInviteCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 chars (exact divisor of 256 -> zero modulo bias)
  const length = 10;
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  let code = '';
  for (let i = 0; i < length; i++) {
    code += chars[bytes[i] & 31];
  }
  return code;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function normalizeIsoDate(value: unknown): string | null {
  if (!value) return null;
  const trimmed = String(value).trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : null;
}

function resolveMinStockUnits(
  rawMinStock: unknown,
  minStockType: unknown,
  schedule: ScheduleTime[],
): number {
  const num = Math.max(0, Number(rawMinStock) || 0);
  if (minStockType === 'days') {
    const daily = calculateDailyDose(schedule);
    return daily > 0 ? roundUnits(num * daily) : num;
  }
  return num;
}

interface LocalPtuExpiryEntry {
  ptuExpiryDate: string | null;
  ptuAlertEnabled: boolean;
  ptuAlertDaysBefore: number;
}

const LOCAL_PTU_EXPIRY_STORAGE_KEY = 'mi_ptu_patient_ptu_expiry_v1';

function readLocalPtuExpiryMap(): Record<string, LocalPtuExpiryEntry> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(LOCAL_PTU_EXPIRY_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, LocalPtuExpiryEntry>) : {};
  } catch {
    return {};
  }
}

function writeLocalPtuExpiryEntry(patientId: string, entry: LocalPtuExpiryEntry): void {
  if (typeof window === 'undefined' || !patientId) return;
  try {
    const map = readLocalPtuExpiryMap();
    map[patientId] = entry;
    window.localStorage.setItem(LOCAL_PTU_EXPIRY_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function removeLocalPtuExpiryEntry(patientId: string): void {
  if (typeof window === 'undefined' || !patientId) return;
  try {
    const map = readLocalPtuExpiryMap();
    if (patientId in map) {
      delete map[patientId];
      window.localStorage.setItem(LOCAL_PTU_EXPIRY_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // Ignore storage errors
  }
}

function normalizeAlertDaysBefore(value: unknown): number {
  const num = Math.round(Number(value));
  if (!Number.isFinite(num) || num < 1) return 15;
  return Math.min(365, num);
}

function isMissingPtuColumnError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  if (error.code === 'PGRST204' || error.code === '42703') return true;
  const msg = String(error.message || '');
  return /ptu_expiry_date|ptu_alert_enabled|ptu_alert_days_before/i.test(msg);
}

function mapSupabasePatient(row: Record<string, unknown>): Patient {
  const id = String(row.id);
  const hasDbPtuColumns =
    'ptu_expiry_date' in row || 'ptu_alert_enabled' in row || 'ptu_alert_days_before' in row;
  const localFallback = hasDbPtuColumns ? null : readLocalPtuExpiryMap()[id] ?? null;

  const ptuExpiryDate = hasDbPtuColumns
    ? row.ptu_expiry_date
      ? String(row.ptu_expiry_date)
      : null
    : localFallback?.ptuExpiryDate ?? null;

  const ptuAlertEnabled = hasDbPtuColumns
    ? Boolean(row.ptu_alert_enabled) && Boolean(ptuExpiryDate)
    : Boolean(localFallback?.ptuAlertEnabled) && Boolean(ptuExpiryDate);

  const ptuAlertDaysBefore = hasDbPtuColumns
    ? normalizeAlertDaysBefore(row.ptu_alert_days_before)
    : normalizeAlertDaysBefore(localFallback?.ptuAlertDaysBefore);

  return {
    id,
    familyGroupId: String(row.family_group_id),
    name: String(row.name || ''),
    birthDate: row.birth_date ? String(row.birth_date) : null,
    cipCode: row.health_card_cip ? String(row.health_card_cip) : null,
    notes: null,
    healthCardUrl: null,
    healthCardMime: null,
    healthCardFilename: null,
    ptuExpiryDate,
    ptuAlertEnabled,
    ptuAlertDaysBefore,
    createdAt: String(row.created_at || new Date().toISOString()),
  };
}

function mapSupabaseBox(row: Record<string, unknown>): MedicationBox {
  return {
    id: String(row.id),
    medicationId: String(row.medication_id),
    batchCode: String(row.barcode || ''),
    expiryDate: String(row.expiry_date || ''),
    initialUnits: Number(row.initial_units) || 0,
    remainingUnits: Number(row.remaining_units) || 0,
    createdAt: String(row.created_at || new Date().toISOString()),
  };
}

interface DeductionModeCandidate {
  auto?: string;
  manual?: string;
}

const DEDUCTION_MODE_CANDIDATES: ReadonlyArray<DeductionModeCandidate> = [
  { auto: 'auto', manual: 'manual' },
  { auto: 'automatic', manual: 'manual' },
  { auto: 'AUTO', manual: 'MANUAL' },
  { auto: 'AUTOMATIC', manual: 'MANUAL' },
  { auto: 'scheduled', manual: 'manual' },
  { auto: 'auto', manual: 'on_demand' },
  { auto: 'automatic', manual: 'on_demand' },
  { auto: 'scheduled', manual: 'on_demand' },
  { auto: 'auto', manual: 'prn' },
  { auto: 'automatic', manual: 'prn' },
  { auto: 'automatico', manual: 'manual' },
  { auto: 'AUTO', manual: 'ON_DEMAND' },
  // Final fallback: omit deduction_mode so PostgreSQL uses the column's DEFAULT
  {},
];

let resolvedDeductionModePair: DeductionModeCandidate = DEDUCTION_MODE_CANDIDATES[0];

function isManualDeductionMode(val: unknown): boolean {
  const lower = String(val ?? '')
    .trim()
    .toLowerCase();
  return (
    lower === 'manual' ||
    lower === 'demand' ||
    lower === 'on_demand' ||
    lower === 'as_needed' ||
    lower === 'prn'
  );
}

function learnDeductionModeFromRow(rawMode: unknown): void {
  if (typeof rawMode !== 'string') return;
  const trimmed = rawMode.trim();
  if (!trimmed) return;
  if (isManualDeductionMode(trimmed)) {
    const matched = DEDUCTION_MODE_CANDIDATES.find((c) => c.manual === trimmed);
    if (matched && resolvedDeductionModePair.manual !== trimmed) {
      resolvedDeductionModePair = { ...resolvedDeductionModePair, manual: trimmed };
    }
  } else {
    const matched = DEDUCTION_MODE_CANDIDATES.find((c) => c.auto === trimmed);
    if (matched) {
      resolvedDeductionModePair = matched;
    } else {
      resolvedDeductionModePair = { ...resolvedDeductionModePair, auto: trimmed };
    }
  }
}

function isDeductionModeCheckError(error: { message?: string } | null | undefined): boolean {
  const msg = error?.message || '';
  return /medications_deduction_mode_check|deduction_mode.*check/i.test(msg);
}

async function runWithDeductionModeFallback<
  R extends { data: unknown; error: { message?: string } | null },
>(operation: (modePair: DeductionModeCandidate) => PromiseLike<R>): Promise<R> {
  const orderedCandidates: DeductionModeCandidate[] = [
    resolvedDeductionModePair,
    ...DEDUCTION_MODE_CANDIDATES.filter(
      (c) =>
        c.auto !== resolvedDeductionModePair.auto ||
        c.manual !== resolvedDeductionModePair.manual,
    ),
  ];

  let lastResult: R | undefined;

  for (const candidate of orderedCandidates) {
    lastResult = await operation(candidate);
    if (!lastResult.error) {
      if (candidate.auto !== undefined || candidate.manual !== undefined) {
        resolvedDeductionModePair = candidate;
      }
      return lastResult;
    }
    if (!isDeductionModeCheckError(lastResult.error)) {
      return lastResult;
    }
  }

  return lastResult!;
}

function mapSupabaseMedication(
  row: Record<string, unknown>,
  boxes: MedicationBox[],
): Medication {
  learnDeductionModeFromRow(row.deduction_mode);
  const rawSchedule = Array.isArray(row.schedule) ? (row.schedule as ScheduleTime[]) : [];
  return {
    id: String(row.id),
    patientId: String(row.patient_id),
    cnCode: row.national_code ? String(row.national_code) : null,
    name: String(row.name || ''),
    activeIngredient: row.active_ingredients ? String(row.active_ingredients) : null,
    dosePerUnit: row.dosage ? String(row.dosage) : null,
    indication: row.description ? String(row.description) : null,
    discountMode: isManualDeductionMode(row.deduction_mode) ? 'manual' : 'auto',
    scheduleTimes: rawSchedule,
    minStock: Number(row.min_stock) || 10,
    minStockType: 'units',
    stockBase: Number(row.stock_base) || 0,
    referenceTimestamp: String(
      row.stock_reference_at || row.created_at || new Date().toISOString(),
    ),
    unitsPerBox: Number(row.units_per_box) || 30,
    nextPickupDate: row.next_pickup_date ? normalizeIsoDate(String(row.next_pickup_date).slice(0, 10)) : null,
    createdAt: String(row.created_at || new Date().toISOString()),
    boxes: sortBoxesFEFO(boxes),
  };
}

async function consolidateMedicationInSupabase(medId: string): Promise<{
  medRow: Record<string, unknown>;
  boxes: MedicationBox[];
}> {
  if (!supabase) {
    throw new AuthFriendlyError(
      `Falta configurar las variables de entorno de Supabase: ${missingSupabaseEnvVars.join(', ')}.`,
      'missing_env',
    );
  }

  const { data: medRow, error: medErr } = await supabase
    .from('medications')
    .select('*')
    .eq('id', medId)
    .single();
  if (medErr || !medRow) {
    throw new Error('Medicamento no encontrado.');
  }

  const { data: boxRows, error: boxErr } = await supabase
    .from('medication_boxes')
    .select('*')
    .eq('medication_id', medId);
  if (boxErr) {
    throw new Error(boxErr.message || 'No se pudieron cargar las cajas del medicamento.');
  }

  const boxes = sortBoxesFEFO((boxRows ?? []).map((b) => mapSupabaseBox(b)));
  const now = new Date();
  const scheduleTimes = Array.isArray(medRow.schedule)
    ? (medRow.schedule as ScheduleTime[])
    : [];
  const elapsed =
    !isManualDeductionMode(medRow.deduction_mode)
      ? calculateElapsedScheduledUnits(
          scheduleTimes,
          String(medRow.stock_reference_at || medRow.created_at || now.toISOString()),
          now,
        )
      : 0;

  if (elapsed > 0) {
    let remainingToDeduct = elapsed;
    for (const box of boxes) {
      if (remainingToDeduct <= 0) break;
      if (box.remainingUnits > 0) {
        const deducted = Math.min(box.remainingUnits, remainingToDeduct);
        const nextRem = roundUnits(box.remainingUnits - deducted);
        remainingToDeduct = roundUnits(remainingToDeduct - deducted);
        box.remainingUnits = nextRem;
        const { error: updBoxErr } = await supabase
          .from('medication_boxes')
          .update({ remaining_units: nextRem })
          .eq('id', box.id);
        if (updBoxErr) {
          throw new Error(updBoxErr.message || 'No se pudo actualizar el stock de la caja.');
        }
      }
    }
    const nextStockBase = Math.max(0, roundUnits((Number(medRow.stock_base) || 0) - elapsed));
    const nowIso = now.toISOString();
    const { error: updMedErr } = await supabase
      .from('medications')
      .update({
        stock_base: nextStockBase,
        stock_reference_at: nowIso,
        updated_at: nowIso,
      })
      .eq('id', medId);
    if (updMedErr) {
      throw new Error(updMedErr.message || 'No se pudo actualizar el stock del medicamento.');
    }
    medRow.stock_base = nextStockBase;
    medRow.stock_reference_at = nowIso;
  }

  return { medRow: medRow as Record<string, unknown>, boxes };
}

function extractUnitsFromCimaName(text: string): number {
  const match =
    /(\d+)\s*(comprimidos|c[aá]psulas|sobres|viales|ampollas|parches|supositorios|unidades|bl[ií]ster)/i.exec(
      text,
    );
  if (match) {
    const num = Number(match[1]);
    if (num > 0 && num <= 500) return num;
  }
  return 30;
}

function normalizeCimaMedication(raw: Record<string, unknown>, cnCode?: string) {
  const nombre = String(raw.nombre || '').trim();
  const pactivos = String(raw.pactivos || '').trim();
  const dosis = String(raw.dosis || '').trim();
  const forma =
    raw.formaFarmaceutica && typeof raw.formaFarmaceutica === 'object'
      ? String((raw.formaFarmaceutica as Record<string, unknown>).nombre || '')
      : '';
  const presentaciones = Array.isArray(raw.presentaciones) ? raw.presentaciones : [];
  let matchedPresName = '';
  let resolvedCn = cnCode || '';

  if (cnCode && presentaciones.length > 0) {
    const found = presentaciones.find(
      (p) => p && typeof p === 'object' && String((p as Record<string, unknown>).cn) === cnCode,
    ) as Record<string, unknown> | undefined;
    if (found) matchedPresName = String(found.nombre || '');
  }
  if (!matchedPresName && presentaciones.length > 0) {
    const first = presentaciones[0] as Record<string, unknown>;
    matchedPresName = String(first.nombre || '');
    if (!resolvedCn && first.cn) resolvedCn = String(first.cn);
  }

  const unitsPerBox = extractUnitsFromCimaName(matchedPresName || nombre);
  const vtm =
    raw.vtm && typeof raw.vtm === 'object'
      ? String((raw.vtm as Record<string, unknown>).nombre || '')
      : '';
  const atcs = Array.isArray(raw.atcs) ? raw.atcs : [];
  const atcLabel =
    atcs.length > 0 && typeof atcs[atcs.length - 1] === 'object'
      ? String((atcs[atcs.length - 1] as Record<string, unknown>).nombre || '')
      : '';

  return {
    cnCode: resolvedCn,
    name: nombre,
    presentationName: matchedPresName,
    activeIngredient: pactivos || vtm,
    dosePerUnit: dosis || forma,
    unitsPerBox,
    indication: atcLabel ? `Grupo terapéutico: ${atcLabel}` : forma,
    lab: String(raw.labtitular || ''),
  };
}

async function handleDirectCimaRequest(urlObj: URL): Promise<Response | null> {
  if (urlObj.pathname === '/api/cima/search') {
    const q = (urlObj.searchParams.get('q') || '').trim();
    if (q.length < 2 || q.length > 80) {
      return jsonResponse({ error: 'Introduce al menos 2 caracteres para buscar en CIMA.' }, 400);
    }
    try {
      const cimaRes = await fetch(
        `https://cima.aemps.es/cima/rest/medicamentos?nombre=${encodeURIComponent(q)}&pagina=1`,
        { headers: { Accept: 'application/json' } },
      );
      if (!cimaRes.ok) {
        return jsonResponse({ error: 'No se pudo consultar el catálogo CIMA de la AEMPS.' }, 502);
      }
      const data = (await cimaRes.json()) as { resultados?: Array<Record<string, unknown>> };
      const items = (data.resultados ?? []).slice(0, 8).map((item) => normalizeCimaMedication(item));
      return jsonResponse({ results: items });
    } catch {
      return jsonResponse({ error: 'Error al conectar con la API de CIMA (AEMPS).' }, 502);
    }
  }

  const cnMatch = /^\/api\/cima\/([^/]+)$/.exec(urlObj.pathname);
  if (cnMatch) {
    const cn = decodeURIComponent(cnMatch[1]).replace(/\D/g, '');
    if (!/^\d{6}$/.test(cn)) {
      return jsonResponse(
        { error: 'El Código Nacional (CN) debe tener exactamente 6 dígitos.' },
        400,
      );
    }
    try {
      const cimaRes = await fetch(`https://cima.aemps.es/cima/rest/medicamento?cn=${cn}`, {
        headers: { Accept: 'application/json' },
      });
      if (cimaRes.status === 404 || cimaRes.status === 204) {
        return jsonResponse(
          { error: `No se encontró ningún medicamento en CIMA con CN ${cn}.` },
          404,
        );
      }
      if (!cimaRes.ok) {
        return jsonResponse({ error: 'Error al consultar la API de CIMA (AEMPS).' }, 502);
      }
      const text = await cimaRes.text();
      if (!text.trim()) {
        return jsonResponse({ error: `Código Nacional ${cn} no encontrado en CIMA.` }, 404);
      }
      const raw = JSON.parse(text) as Record<string, unknown>;
      return jsonResponse({ medication: normalizeCimaMedication(raw, cn) });
    } catch {
      return jsonResponse({ error: 'No se pudo consultar CIMA en este momento.' }, 502);
    }
  }

  return null;
}

/**
 * Handles all database operations directly via @supabase/supabase-js without local /api routes.
 */
async function handleDirectSupabaseRequest(
  path: string,
  method: string,
  bodyObj: Record<string, unknown>,
): Promise<Response | null> {
  if (!supabase) {
    return jsonResponse(
      {
        error: `Falta configurar las variables de entorno de Supabase: ${missingSupabaseEnvVars.join(', ')}.`,
      },
      500,
    );
  }

  const { data: sessionData } = await supabase.auth.getSession();
  const authUser = sessionData.session?.user;

  // Public invite preview: GET /api/invites/:code
  const invitePreviewMatch = /^\/api\/invites\/([^/]+)$/.exec(path);
  if (invitePreviewMatch && method === 'GET') {
    const code = decodeURIComponent(invitePreviewMatch[1])
      .replace(/[^A-Za-z0-9]/g, '')
      .toUpperCase();
    const preview = await getInvitePreview(code);
    if (!preview) return jsonResponse({ error: 'Invitación no encontrada.' }, 404);
    return jsonResponse({ group: preview });
  }

  if (!authUser) {
    return jsonResponse({ error: 'No autorizado.' }, 401);
  }

  const uid = authUser.id;
  const userEmail = authUser.email || '';
  const userName =
    (authUser.user_metadata?.full_name as string | undefined) ||
    (authUser.user_metadata?.name as string | undefined) ||
    userEmail.split('@')[0] ||
    'Usuario';

  try {
    // GET /api/me
    if (path === '/api/me' && method === 'GET') {
      const userProfile: UserProfile = {
        id: 1,
        uid,
        email: userEmail,
        displayName: userName,
        photoUrl: (authUser.user_metadata?.avatar_url as string | undefined) || null,
      };

      const { data: myMemberships, error: memErr } = await supabase
        .from('family_members')
        .select('*')
        .eq('user_id', uid);

      if (memErr) {
        return jsonResponse(
          { error: memErr.message || 'No se pudieron cargar tus grupos familiares.' },
          500,
        );
      }

      const groupIds = (myMemberships ?? []).map((m) => String(m.family_group_id));
      if (groupIds.length === 0) {
        return jsonResponse({ user: userProfile, groups: [] });
      }

      const [
        { data: groupRows, error: grpErr },
        { data: allMemberRows, error: allMemErr },
        { data: allPatientRows, error: patErr },
      ] = await Promise.all([
        supabase
          .from('family_groups')
          .select('*')
          .in('id', groupIds)
          .order('created_at', { ascending: true }),
        supabase.from('family_members').select('*').in('family_group_id', groupIds),
        supabase.from('patients').select('id, family_group_id').in('family_group_id', groupIds),
      ]);

      if (grpErr || allMemErr || patErr) {
        return jsonResponse(
          {
            error:
              grpErr?.message ||
              allMemErr?.message ||
              patErr?.message ||
              'No se pudieron sincronizar tus familias.',
          },
          500,
        );
      }

      const groups: FamilyGroupSummary[] = (groupRows ?? []).map((g) => {
        const gid = String(g.id);
        const members: FamilyMember[] = (allMemberRows ?? [])
          .filter((m) => String(m.family_group_id) === gid)
          .map((m) => {
            const mid = String(m.user_id);
            return {
              id: String(m.id),
              userId: mid,
              role: String(m.role || 'admin'),
              joinedAt: String(m.joined_at || new Date().toISOString()),
              email: mid === uid ? userEmail : `ID ${mid.slice(0, 8)}`,
              displayName: mid === uid ? userName : 'Miembro familiar',
              photoUrl: null,
            };
          });
        const patientCount = (allPatientRows ?? []).filter(
          (p) => String(p.family_group_id) === gid,
        ).length;
        return {
          id: gid,
          name: String(g.name || ''),
          inviteCode: String(g.invite_code || ''),
          createdBy: String(g.created_by || ''),
          createdAt: String(g.created_at || new Date().toISOString()),
          role: 'admin',
          members,
          patientCount,
        };
      });

      return jsonResponse({ user: userProfile, groups });
    }

    // POST /api/groups
    if (path === '/api/groups' && method === 'POST') {
      const name = String(bodyObj.name || '').trim();
      if (!name) {
        return jsonResponse({ error: 'El nombre del grupo es obligatorio.' }, 400);
      }
      const inviteCode = generateInviteCode();

      // 1. Prefer atomic SECURITY DEFINER RPC (inserts group + admin membership in one step)
      const { data: rpcData, error: rpcErr } = await supabase.rpc('create_family_group', {
        p_name: name,
        p_invite_code: inviteCode,
      });

      if (!rpcErr && rpcData) {
        const row = Array.isArray(rpcData)
          ? (rpcData[0] as Record<string, unknown> | undefined)
          : (rpcData as Record<string, unknown>);
        if (row && row.id) {
          return jsonResponse(
            {
              group: {
                id: String(row.id),
                name: String(row.name || name),
                inviteCode: String(row.invite_code || inviteCode),
                createdBy: String(row.created_by || uid),
                createdAt: String(row.created_at || new Date().toISOString()),
              },
            },
            201,
          );
        }
      }

      if (rpcErr && !isMissingRpcFunctionError(rpcErr)) {
        return jsonResponse(
          { error: rpcErr.message || 'No se pudo crear el grupo familiar.' },
          500,
        );
      }

      // 2. Fallback to direct table inserts when RPC is not installed yet
      const { data: grp, error: grpErr } = await supabase
        .from('family_groups')
        .insert({
          name,
          invite_code: inviteCode,
          created_by: uid,
        })
        .select('*')
        .single();
      if (grpErr || !grp) {
        return jsonResponse({ error: grpErr?.message || 'No se pudo crear el grupo.' }, 500);
      }
      const { error: memberErr } = await supabase.from('family_members').insert({
        family_group_id: grp.id,
        user_id: uid,
        role: 'admin',
      });
      if (memberErr) {
        await supabase.from('family_groups').delete().eq('id', grp.id);
        return jsonResponse(
          { error: memberErr.message || 'No se pudo asociar tu usuario al grupo familiar.' },
          500,
        );
      }
      return jsonResponse(
        {
          group: {
            id: String(grp.id),
            name: String(grp.name || ''),
            inviteCode: String(grp.invite_code || ''),
            createdBy: String(grp.created_by || ''),
            createdAt: String(grp.created_at || new Date().toISOString()),
          },
        },
        201,
      );
    }

    // GET / PATCH / DELETE /api/groups/:groupId
    const groupMatch = /^\/api\/groups\/([^/]+)$/.exec(path);
    if (groupMatch) {
      const groupId = groupMatch[1];
      if (method === 'GET') {
        const [
          { data: grp, error: grpErr },
          { data: memberRows, error: memErr },
          { data: patientRows, error: patErr },
        ] = await Promise.all([
          supabase.from('family_groups').select('*').eq('id', groupId).maybeSingle(),
          supabase.from('family_members').select('*').eq('family_group_id', groupId),
          supabase
            .from('patients')
            .select('*')
            .eq('family_group_id', groupId)
            .order('created_at', { ascending: true }),
        ]);
        if (grpErr || memErr || patErr) {
          return jsonResponse(
            {
              error:
                grpErr?.message ||
                memErr?.message ||
                patErr?.message ||
                'Error al cargar el grupo familiar.',
            },
            500,
          );
        }
        if (!grp) return jsonResponse({ error: 'Grupo no encontrado.' }, 404);

        const patientsList = (patientRows ?? []).map((p) =>
          mapSupabasePatient(p as Record<string, unknown>),
        );
        const patientIds = patientsList.map((p) => p.id);

        let medicationsList: Medication[] = [];
        if (patientIds.length > 0) {
          const { data: medRows, error: medErr } = await supabase
            .from('medications')
            .select('*')
            .in('patient_id', patientIds)
            .order('created_at', { ascending: true });
          if (medErr) {
            return jsonResponse(
              { error: medErr.message || 'Error al cargar los medicamentos.' },
              500,
            );
          }

          const medIds = (medRows ?? []).map((m) => String(m.id));
          let boxRows: Record<string, unknown>[] = [];
          if (medIds.length > 0) {
            const { data: fetchedBoxes, error: boxErr } = await supabase
              .from('medication_boxes')
              .select('*')
              .in('medication_id', medIds);
            if (boxErr) {
              return jsonResponse(
                { error: boxErr.message || 'Error al cargar las cajas de medicación.' },
                500,
              );
            }
            boxRows = (fetchedBoxes ?? []) as Record<string, unknown>[];
          }

          const boxesByMed = new Map<string, MedicationBox[]>();
          for (const b of boxRows) {
            const mapped = mapSupabaseBox(b);
            const list = boxesByMed.get(mapped.medicationId) ?? [];
            list.push(mapped);
            boxesByMed.set(mapped.medicationId, list);
          }

          medicationsList = (medRows ?? []).map((m) =>
            mapSupabaseMedication(
              m as Record<string, unknown>,
              boxesByMed.get(String(m.id)) ?? [],
            ),
          );
        }

        const members: FamilyMember[] = (memberRows ?? []).map((m) => {
          const mid = String(m.user_id);
          return {
            id: String(m.id),
            userId: mid,
            role: String(m.role || 'admin'),
            joinedAt: String(m.joined_at || new Date().toISOString()),
            email: mid === uid ? userEmail : `ID ${mid.slice(0, 8)}`,
            displayName: mid === uid ? userName : 'Miembro familiar',
            photoUrl: null,
          };
        });

        const fullState: GroupFullState = {
          group: {
            id: String(grp.id),
            name: String(grp.name || ''),
            inviteCode: String(grp.invite_code || ''),
            createdBy: String(grp.created_by || ''),
            createdAt: String(grp.created_at || new Date().toISOString()),
          },
          members,
          patients: patientsList,
          medications: medicationsList,
        };
        return jsonResponse(fullState);
      }

      if (method === 'PATCH') {
        const name = String(bodyObj.name || '').trim();
        if (!name) return jsonResponse({ error: 'El nombre es obligatorio.' }, 400);
        const { data: grp, error } = await supabase
          .from('family_groups')
          .update({ name })
          .eq('id', groupId)
          .select('*')
          .single();
        if (error || !grp) {
          return jsonResponse({ error: error?.message || 'No se pudo renombrar.' }, 500);
        }
        return jsonResponse({
          group: {
            id: String(grp.id),
            name: String(grp.name || ''),
            inviteCode: String(grp.invite_code || ''),
            createdBy: String(grp.created_by || ''),
            createdAt: String(grp.created_at || new Date().toISOString()),
          },
        });
      }

      if (method === 'DELETE') {
        const { error } = await supabase.from('family_groups').delete().eq('id', groupId);
        if (error) {
          return jsonResponse({ error: error.message || 'No se pudo eliminar la familia.' }, 500);
        }
        return jsonResponse({ ok: true });
      }
    }

    // POST /api/groups/:groupId/regenerate-invite
    const regenMatch = /^\/api\/groups\/([^/]+)\/regenerate-invite$/.exec(path);
    if (regenMatch && method === 'POST') {
      const groupId = regenMatch[1];
      const inviteCode = generateInviteCode();
      const { data: grp, error } = await supabase
        .from('family_groups')
        .update({ invite_code: inviteCode })
        .eq('id', groupId)
        .select('*')
        .single();
      if (error || !grp) {
        return jsonResponse({ error: error?.message || 'No se pudo renovar el código.' }, 500);
      }
      return jsonResponse({
        group: {
          id: String(grp.id),
          name: String(grp.name || ''),
          inviteCode: String(grp.invite_code || ''),
          createdBy: String(grp.created_by || ''),
          createdAt: String(grp.created_at || new Date().toISOString()),
        },
      });
    }

    // POST /api/groups/:groupId/leave
    const leaveMatch = /^\/api\/groups\/([^/]+)\/leave$/.exec(path);
    if (leaveMatch && method === 'POST') {
      const groupId = leaveMatch[1];
      const { error } = await supabase
        .from('family_members')
        .delete()
        .eq('family_group_id', groupId)
        .eq('user_id', uid);
      if (error) {
        return jsonResponse({ error: error.message || 'No se pudo abandonar el grupo.' }, 500);
      }
      return jsonResponse({ ok: true });
    }

    // POST /api/invites/:code/accept
    const acceptMatch = /^\/api\/invites\/([^/]+)\/accept$/.exec(path);
    if (acceptMatch && method === 'POST') {
      const code = decodeURIComponent(acceptMatch[1])
        .replace(/[^A-Za-z0-9]/g, '')
        .toUpperCase();

      if (!code) {
        return jsonResponse({ error: 'Código de invitación no válido.' }, 400);
      }

      // 1. Prefer SECURITY DEFINER RPC so non-members can join under strict Supabase RLS
      const { data: rpcData, error: rpcErr } = await supabase.rpc('accept_family_invite', {
        p_invite_code: code,
      });

      if (!rpcErr && rpcData) {
        const row = Array.isArray(rpcData)
          ? (rpcData[0] as Record<string, unknown> | undefined)
          : (rpcData as Record<string, unknown>);
        if (row && row.id) {
          return jsonResponse({
            group: {
              id: String(row.id),
              name: String(row.name || ''),
              inviteCode: String(row.invite_code || code),
            },
          });
        }
      }

      if (rpcErr && !isMissingRpcFunctionError(rpcErr)) {
        const msg = String(rpcErr.message || 'No se pudo aceptar la invitación.');
        const status = /no válido|not found|no encontrada/i.test(msg) ? 404 : 500;
        return jsonResponse({ error: msg }, status);
      }

      // 2. Fallback when RPC function is not installed yet in Supabase
      const { data: grp, error: grpErr } = await supabase
        .from('family_groups')
        .select('*')
        .eq('invite_code', code)
        .maybeSingle();
      if (grpErr) {
        return jsonResponse({ error: grpErr.message || 'No se pudo comprobar la invitación.' }, 500);
      }
      if (!grp) {
        return jsonResponse(
          {
            error:
              'No se pudo validar la invitación. Comprueba que el código sea correcto o ejecuta la función SQL de invitaciones en Supabase.',
          },
          404,
        );
      }
      const { error: upsertErr } = await supabase.from('family_members').upsert(
        {
          family_group_id: grp.id,
          user_id: uid,
          role: 'admin',
        },
        { onConflict: 'family_group_id,user_id' },
      );
      if (upsertErr) {
        return jsonResponse({ error: upsertErr.message || 'No se pudo unir al grupo.' }, 500);
      }
      return jsonResponse({
        group: {
          id: String(grp.id),
          name: String(grp.name || ''),
          inviteCode: String(grp.invite_code || ''),
        },
      });
    }

    // POST /api/groups/:groupId/patients
    const createPatientMatch = /^\/api\/groups\/([^/]+)\/patients$/.exec(path);
    if (createPatientMatch && method === 'POST') {
      const groupId = createPatientMatch[1];
      const ptuExpiryDate = normalizeIsoDate(bodyObj.ptuExpiryDate);
      const ptuAlertEnabled = Boolean(bodyObj.ptuAlertEnabled) && Boolean(ptuExpiryDate);
      const ptuAlertDaysBefore = normalizeAlertDaysBefore(bodyObj.ptuAlertDaysBefore);

      const baseInsertPayload = {
        family_group_id: groupId,
        name: String(bodyObj.name || '').trim(),
        birth_date: normalizeIsoDate(bodyObj.birthDate),
        health_card_cip: bodyObj.cipCode
          ? String(bodyObj.cipCode).trim().toUpperCase()
          : null,
      };

      let { data: pat, error } = await supabase
        .from('patients')
        .insert({
          ...baseInsertPayload,
          ptu_expiry_date: ptuExpiryDate,
          ptu_alert_enabled: ptuAlertEnabled,
          ptu_alert_days_before: ptuAlertDaysBefore,
        })
        .select('*')
        .single();

      let usedLocalPtuFallback = false;
      if (error && isMissingPtuColumnError(error)) {
        usedLocalPtuFallback = true;
        const retry = await supabase
          .from('patients')
          .insert(baseInsertPayload)
          .select('*')
          .single();
        pat = retry.data;
        error = retry.error;
      }

      if (error || !pat) {
        return jsonResponse({ error: error?.message || 'No se pudo crear el paciente.' }, 500);
      }

      const patId = String((pat as Record<string, unknown>).id);
      if (usedLocalPtuFallback) {
        writeLocalPtuExpiryEntry(patId, {
          ptuExpiryDate,
          ptuAlertEnabled,
          ptuAlertDaysBefore,
        });
      }

      return jsonResponse({ patient: mapSupabasePatient(pat as Record<string, unknown>) }, 201);
    }

    // PATCH / DELETE /api/patients/:patientId
    const patientMatch = /^\/api\/patients\/([^/]+)$/.exec(path);
    if (patientMatch) {
      const patientId = patientMatch[1];
      if (method === 'PATCH') {
        const hasPtuPayload =
          'ptuExpiryDate' in bodyObj ||
          'ptuAlertEnabled' in bodyObj ||
          'ptuAlertDaysBefore' in bodyObj;

        const ptuExpiryDate = normalizeIsoDate(bodyObj.ptuExpiryDate);
        const ptuAlertEnabled = Boolean(bodyObj.ptuAlertEnabled) && Boolean(ptuExpiryDate);
        const ptuAlertDaysBefore = normalizeAlertDaysBefore(bodyObj.ptuAlertDaysBefore);

        const baseUpdatePayload = {
          name: String(bodyObj.name || '').trim(),
          birth_date: normalizeIsoDate(bodyObj.birthDate),
          health_card_cip: bodyObj.cipCode
            ? String(bodyObj.cipCode).trim().toUpperCase()
            : null,
          updated_at: new Date().toISOString(),
        };

        const fullUpdatePayload = hasPtuPayload
          ? {
              ...baseUpdatePayload,
              ptu_expiry_date: ptuExpiryDate,
              ptu_alert_enabled: ptuAlertEnabled,
              ptu_alert_days_before: ptuAlertDaysBefore,
            }
          : baseUpdatePayload;

        let { data: pat, error } = await supabase
          .from('patients')
          .update(fullUpdatePayload)
          .eq('id', patientId)
          .select('*')
          .single();

        let usedLocalPtuFallback = false;
        if (error && hasPtuPayload && isMissingPtuColumnError(error)) {
          usedLocalPtuFallback = true;
          const retry = await supabase
            .from('patients')
            .update(baseUpdatePayload)
            .eq('id', patientId)
            .select('*')
            .single();
          pat = retry.data;
          error = retry.error;
        }

        if (error || !pat) {
          return jsonResponse({ error: error?.message || 'No se pudo actualizar paciente.' }, 500);
        }

        if (hasPtuPayload && usedLocalPtuFallback) {
          writeLocalPtuExpiryEntry(patientId, {
            ptuExpiryDate,
            ptuAlertEnabled,
            ptuAlertDaysBefore,
          });
        }

        return jsonResponse({ patient: mapSupabasePatient(pat as Record<string, unknown>) });
      }
      if (method === 'DELETE') {
        const { error } = await supabase.from('patients').delete().eq('id', patientId);
        if (error) {
          return jsonResponse({ error: error.message || 'No se pudo eliminar el paciente.' }, 500);
        }
        removeLocalPtuExpiryEntry(patientId);
        return jsonResponse({ ok: true });
      }
    }

    // GET / DELETE /api/patients/:patientId/health-card (stateless: card images are not persisted)
    const patientHcMatch = /^\/api\/patients\/([^/]+)\/health-card$/.exec(path);
    if (patientHcMatch) {
      if (method === 'GET') {
        return jsonResponse({ error: 'Tarjeta sanitaria no disponible.' }, 404);
      }
      if (method === 'DELETE') {
        return jsonResponse({ ok: true });
      }
    }

    // POST /api/patients/:patientId/medications
    const createMedMatch = /^\/api\/patients\/([^/]+)\/medications$/.exec(path);
    if (createMedMatch && method === 'POST') {
      const patientId = createMedMatch[1];
      const { data: patientRow, error: patLookupErr } = await supabase
        .from('patients')
        .select('id, family_group_id')
        .eq('id', patientId)
        .maybeSingle();
      if (patLookupErr || !patientRow) {
        return jsonResponse(
          { error: patLookupErr?.message || 'Paciente no encontrado.' },
          patLookupErr ? 500 : 404,
        );
      }

      const initialBox = bodyObj.initialBox as
        | { batchCode?: string; expiryDate?: string; initialUnits?: number }
        | undefined;
      const initialExpiryIso = initialBox ? normalizeIsoDate(initialBox.expiryDate) : null;
      const hasInitialBox = Boolean(
        initialBox && initialExpiryIso && (Number(initialBox.initialUnits) || 0) > 0,
      );
      const initialStock = hasInitialBox ? Number(initialBox!.initialUnits) || 0 : 0;
      const schedule = Array.isArray(bodyObj.scheduleTimes)
        ? (bodyObj.scheduleTimes as ScheduleTime[])
        : [];
      const minStockUnits = resolveMinStockUnits(
        bodyObj.minStock ?? 10,
        bodyObj.minStockType,
        schedule,
      );
      const nowIso = new Date().toISOString();

      const isManual = isManualDeductionMode(bodyObj.discountMode);
      const { data: medRow, error } = await runWithDeductionModeFallback((modePair) => {
        const modeVal = isManual ? modePair.manual : modePair.auto;
        const insertPayload: Record<string, unknown> = {
          family_group_id: patientRow.family_group_id,
          patient_id: patientId,
          national_code: bodyObj.cnCode ? String(bodyObj.cnCode) : null,
          name: String(bodyObj.name || '').trim(),
          active_ingredients: bodyObj.activeIngredient ? String(bodyObj.activeIngredient) : null,
          dosage: bodyObj.dosePerUnit ? String(bodyObj.dosePerUnit) : null,
          description: bodyObj.indication ? String(bodyObj.indication) : null,
          schedule,
          min_stock: minStockUnits,
          stock_base: initialStock,
          stock_reference_at: nowIso,
          units_per_box: Number(bodyObj.unitsPerBox) || 30,
          next_pickup_date: normalizeIsoDate(bodyObj.nextPickupDate ?? bodyObj.next_pickup_date),
        };
        if (modeVal !== undefined) {
          insertPayload.deduction_mode = modeVal;
        }
        return supabase.from('medications').insert(insertPayload).select('*').single();
      });

      if (error || !medRow) {
        return jsonResponse({ error: error?.message || 'No se pudo crear el medicamento.' }, 500);
      }

      const boxes: MedicationBox[] = [];
      if (hasInitialBox && initialBox && initialExpiryIso) {
        const { data: bRow, error: bErr } = await supabase
          .from('medication_boxes')
          .insert({
            family_group_id: patientRow.family_group_id,
            medication_id: medRow.id,
            barcode: String(initialBox.batchCode || 'LOTE-1').trim(),
            expiry_date: initialExpiryIso,
            initial_units: initialStock,
            remaining_units: initialStock,
          })
          .select('*')
          .single();
        if (bErr) {
          await supabase.from('medications').update({ stock_base: 0 }).eq('id', medRow.id);
          return jsonResponse(
            {
              error:
                bErr.message ||
                'Se creó el medicamento pero no se pudo registrar la caja inicial.',
            },
            500,
          );
        }
        if (bRow) boxes.push(mapSupabaseBox(bRow as Record<string, unknown>));
      }

      return jsonResponse(
        { medication: mapSupabaseMedication(medRow as Record<string, unknown>, boxes) },
        201,
      );
    }

    // POST /api/patients/:patientId/medications/batch
    const batchMedMatch = /^\/api\/patients\/([^/]+)\/medications\/batch$/.exec(path);
    if (batchMedMatch && method === 'POST') {
      const patientId = batchMedMatch[1];
      const { data: patientRow, error: patLookupErr } = await supabase
        .from('patients')
        .select('id, family_group_id')
        .eq('id', patientId)
        .maybeSingle();
      if (patLookupErr || !patientRow) {
        return jsonResponse(
          { error: patLookupErr?.message || 'Paciente no encontrado.' },
          patLookupErr ? 500 : 404,
        );
      }

      const items = Array.isArray(bodyObj.medications) ? bodyObj.medications : [];
      const nowIso = new Date().toISOString();

      const { data: inserted, error } = await runWithDeductionModeFallback((modePair) => {
        const rowsToInsert = items.map((item: Record<string, unknown>) => {
          const modeVal = isManualDeductionMode(item.discountMode)
            ? modePair.manual
            : modePair.auto;
          const rowPayload: Record<string, unknown> = {
            family_group_id: patientRow.family_group_id,
            patient_id: patientId,
            national_code: item.cnCode ? String(item.cnCode) : null,
            name: String(item.name || '').trim(),
            active_ingredients: item.activeIngredient ? String(item.activeIngredient) : null,
            dosage: item.dosePerUnit ? String(item.dosePerUnit) : null,
            description: item.indication ? String(item.indication) : null,
            schedule: Array.isArray(item.scheduleTimes) ? item.scheduleTimes : [],
            min_stock: Number(item.minStock) || 10,
            stock_base: 0,
            stock_reference_at: nowIso,
            units_per_box: Number(item.unitsPerBox) || 30,
            next_pickup_date: normalizeIsoDate(item.next_pickup_date ?? item.nextPickupDate),
          };
          if (modeVal !== undefined) {
            rowPayload.deduction_mode = modeVal;
          }
          return rowPayload;
        });

        return supabase.from('medications').insert(rowsToInsert).select('*');
      });

      if (error) {
        return jsonResponse({ error: error.message || 'No se pudo guardar el PTU.' }, 500);
      }
      const mappedMeds = (inserted ?? []).map((row) =>
        mapSupabaseMedication(row as Record<string, unknown>, []),
      );
      return jsonResponse({ medications: mappedMeds }, 201);
    }

    // PATCH / DELETE /api/medications/:medicationId
    const medMatch = /^\/api\/medications\/([^/]+)$/.exec(path);
    if (medMatch) {
      const medId = medMatch[1];
      if (method === 'PATCH') {
        const { medRow, boxes } = await consolidateMedicationInSupabase(medId);
        let nextStockBase = Number(medRow.stock_base) || 0;

        if (bodyObj.adjustedStock !== undefined && bodyObj.adjustedStock !== null) {
          const targetStock = Math.max(0, roundUnits(Number(bodyObj.adjustedStock) || 0));
          const diff = roundUnits(targetStock - nextStockBase);
          nextStockBase = targetStock;

          if (diff < 0 && boxes.length > 0) {
            let toRemove = Math.abs(diff);
            for (const b of boxes) {
              if (toRemove <= 0) break;
              if (b.remainingUnits > 0) {
                const take = Math.min(b.remainingUnits, toRemove);
                const nextRem = roundUnits(b.remainingUnits - take);
                toRemove = roundUnits(toRemove - take);
                b.remainingUnits = nextRem;
                const { error: boxUpdErr } = await supabase
                  .from('medication_boxes')
                  .update({ remaining_units: nextRem })
                  .eq('id', b.id);
                if (boxUpdErr) {
                  return jsonResponse(
                    { error: boxUpdErr.message || 'No se pudo ajustar el stock de la caja.' },
                    500,
                  );
                }
              }
            }
          } else if (diff > 0 && boxes.length > 0) {
            const lastBox = boxes[boxes.length - 1];
            const nextRem = roundUnits(lastBox.remainingUnits + diff);
            lastBox.remainingUnits = nextRem;
            const { error: boxUpdErr } = await supabase
              .from('medication_boxes')
              .update({ remaining_units: nextRem })
              .eq('id', lastBox.id);
            if (boxUpdErr) {
              return jsonResponse(
                { error: boxUpdErr.message || 'No se pudo ajustar el stock de la caja.' },
                500,
              );
            }
          }
        }

        const nextSchedule =
          bodyObj.scheduleTimes !== undefined
            ? (bodyObj.scheduleTimes as ScheduleTime[])
            : Array.isArray(medRow.schedule)
              ? (medRow.schedule as ScheduleTime[])
              : [];
        const nextMinStock =
          bodyObj.minStock !== undefined
            ? resolveMinStockUnits(bodyObj.minStock, bodyObj.minStockType, nextSchedule)
            : Number(medRow.min_stock) || 10;
        const nowIso = new Date().toISOString();

        const desiredManual =
          bodyObj.discountMode !== undefined
            ? isManualDeductionMode(bodyObj.discountMode)
            : isManualDeductionMode(medRow.deduction_mode);

        const { data: updated, error } = await runWithDeductionModeFallback((modePair) => {
          const nextMode = desiredManual ? modePair.manual : modePair.auto;
          return supabase
            .from('medications')
            .update({
              national_code: bodyObj.cnCode !== undefined ? bodyObj.cnCode : medRow.national_code,
              name: bodyObj.name !== undefined ? String(bodyObj.name).trim() : medRow.name,
              active_ingredients:
                bodyObj.activeIngredient !== undefined
                  ? bodyObj.activeIngredient
                  : medRow.active_ingredients,
              dosage: bodyObj.dosePerUnit !== undefined ? bodyObj.dosePerUnit : medRow.dosage,
              description:
                bodyObj.indication !== undefined ? bodyObj.indication : medRow.description,
              deduction_mode:
                bodyObj.discountMode !== undefined
                  ? nextMode ?? medRow.deduction_mode
                  : medRow.deduction_mode,
              schedule: nextSchedule,
              min_stock: nextMinStock,
              units_per_box:
                bodyObj.unitsPerBox !== undefined
                  ? Number(bodyObj.unitsPerBox)
                  : medRow.units_per_box,
              next_pickup_date:
                'nextPickupDate' in bodyObj || 'next_pickup_date' in bodyObj
                  ? normalizeIsoDate(bodyObj.nextPickupDate ?? bodyObj.next_pickup_date)
                  : medRow.next_pickup_date ?? null,
              stock_base: nextStockBase,
              stock_reference_at: nowIso,
              updated_at: nowIso,
            })
            .eq('id', medId)
            .select('*')
            .single();
        });

        if (error || !updated) {
          return jsonResponse(
            { error: error?.message || 'No se pudo actualizar el medicamento.' },
            500,
          );
        }
        return jsonResponse({
          medication: mapSupabaseMedication(updated as Record<string, unknown>, boxes),
        });
      }

      if (method === 'DELETE') {
        const { error } = await supabase.from('medications').delete().eq('id', medId);
        if (error) {
          return jsonResponse(
            { error: error.message || 'No se pudo eliminar el medicamento.' },
            500,
          );
        }
        return jsonResponse({ ok: true });
      }
    }

    // POST /api/medications/:medicationId/dose
    const doseMatch = /^\/api\/medications\/([^/]+)\/dose$/.exec(path);
    if (doseMatch && method === 'POST') {
      const medId = doseMatch[1];
      const amount = Math.max(0.25, Number(bodyObj.amount) || 1);
      const { medRow, boxes } = await consolidateMedicationInSupabase(medId);

      let toDeduct = amount;
      for (const b of boxes) {
        if (toDeduct <= 0) break;
        if (b.remainingUnits > 0) {
          const take = Math.min(b.remainingUnits, toDeduct);
          const nextRem = roundUnits(b.remainingUnits - take);
          toDeduct = roundUnits(toDeduct - take);
          b.remainingUnits = nextRem;
          const { error: boxErr } = await supabase
            .from('medication_boxes')
            .update({ remaining_units: nextRem })
            .eq('id', b.id);
          if (boxErr) {
            return jsonResponse(
              { error: boxErr.message || 'No se pudo descontar de la caja.' },
              500,
            );
          }
        }
      }

      const nextStockBase = Math.max(0, roundUnits((Number(medRow.stock_base) || 0) - amount));
      const nowIso = new Date().toISOString();
      const { data: updated, error: updErr } = await supabase
        .from('medications')
        .update({
          stock_base: nextStockBase,
          stock_reference_at: nowIso,
          updated_at: nowIso,
        })
        .eq('id', medId)
        .select('*')
        .single();

      if (updErr || !updated) {
        return jsonResponse(
          { error: updErr?.message || 'No se pudo actualizar el stock del medicamento.' },
          500,
        );
      }

      return jsonResponse({
        medication: mapSupabaseMedication(updated as Record<string, unknown>, boxes),
      });
    }

    // POST /api/medications/:medicationId/boxes
    const addBoxMatch = /^\/api\/medications\/([^/]+)\/boxes$/.exec(path);
    if (addBoxMatch && method === 'POST') {
      const medId = addBoxMatch[1];
      const initialUnits = Math.max(0.5, Number(bodyObj.initialUnits) || 30);
      const expiryIso = normalizeIsoDate(bodyObj.expiryDate);
      if (!expiryIso) {
        return jsonResponse(
          { error: 'La fecha de caducidad debe tener formato AAAA-MM-DD.' },
          400,
        );
      }
      const { medRow } = await consolidateMedicationInSupabase(medId);

      const { data: boxRow, error } = await supabase
        .from('medication_boxes')
        .insert({
          family_group_id: medRow.family_group_id,
          medication_id: medId,
          barcode: String(bodyObj.batchCode || 'LOTE-1').trim(),
          expiry_date: expiryIso,
          initial_units: initialUnits,
          remaining_units: initialUnits,
        })
        .select('*')
        .single();

      if (error || !boxRow) {
        return jsonResponse({ error: error?.message || 'No se pudo añadir la caja.' }, 500);
      }

      const nextStockBase = roundUnits((Number(medRow.stock_base) || 0) + initialUnits);
      const nowIso = new Date().toISOString();
      const hasPickupUpdate =
        'nextPickupDate' in bodyObj || 'next_pickup_date' in bodyObj;
      const medUpdatePayload: Record<string, unknown> = {
        stock_base: nextStockBase,
        stock_reference_at: nowIso,
        updated_at: nowIso,
      };
      if (hasPickupUpdate) {
        medUpdatePayload.next_pickup_date = normalizeIsoDate(
          bodyObj.nextPickupDate ?? bodyObj.next_pickup_date,
        );
      }

      const { error: updErr } = await supabase
        .from('medications')
        .update(medUpdatePayload)
        .eq('id', medId);

      if (updErr) {
        return jsonResponse(
          { error: updErr.message || 'Se añadió la caja pero no se actualizó el stock total.' },
          500,
        );
      }

      return jsonResponse({ box: mapSupabaseBox(boxRow as Record<string, unknown>) }, 201);
    }

    // DELETE /api/boxes/:boxId
    const delBoxMatch = /^\/api\/boxes\/([^/]+)$/.exec(path);
    if (delBoxMatch && method === 'DELETE') {
      const boxId = delBoxMatch[1];
      const { data: boxRow, error: fetchErr } = await supabase
        .from('medication_boxes')
        .select('*')
        .eq('id', boxId)
        .maybeSingle();

      if (fetchErr) {
        return jsonResponse({ error: fetchErr.message || 'No se pudo consultar la caja.' }, 500);
      }

      if (boxRow) {
        const medId = String(boxRow.medication_id);
        const { medRow } = await consolidateMedicationInSupabase(medId);
        const { data: freshBox, error: freshErr } = await supabase
          .from('medication_boxes')
          .select('*')
          .eq('id', boxId)
          .maybeSingle();
        if (freshErr) {
          return jsonResponse(
            { error: freshErr.message || 'No se pudo leer el saldo de la caja.' },
            500,
          );
        }
        const rem = Number(freshBox?.remaining_units) || 0;
        const { error: delErr } = await supabase.from('medication_boxes').delete().eq('id', boxId);
        if (delErr) {
          return jsonResponse({ error: delErr.message || 'No se pudo eliminar la caja.' }, 500);
        }
        const nextStockBase = Math.max(0, roundUnits((Number(medRow.stock_base) || 0) - rem));
        const nowIso = new Date().toISOString();
        const { error: updErr } = await supabase
          .from('medications')
          .update({
            stock_base: nextStockBase,
            stock_reference_at: nowIso,
            updated_at: nowIso,
          })
          .eq('id', medId);
        if (updErr) {
          return jsonResponse(
            { error: updErr.message || 'Se eliminó la caja pero no se actualizó el stock.' },
            500,
          );
        }
      }
      return jsonResponse({ ok: true });
    }

    // POST /api/account/wipe-data — deletes all user's families/patients/medications/boxes & local storage
    if (path === '/api/account/wipe-data' && method === 'POST') {
      const { data: rpcData, error: rpcErr } = await supabase.rpc('wipe_my_account_data');

      if (!rpcErr) {
        await clearAllLocalAppStorage({ includeAuth: false });
        return jsonResponse({ ok: true, result: rpcData ?? null });
      }

      if (!isMissingRpcFunctionError(rpcErr)) {
        return jsonResponse(
          { error: rpcErr.message || 'No se pudieron borrar los datos de tu cuenta.' },
          500,
        );
      }

      // Fallback when wipe_my_account_data RPC is not installed yet in Supabase
      const { data: myMemberships, error: memErr } = await supabase
        .from('family_members')
        .select('family_group_id')
        .eq('user_id', uid);
      if (memErr) {
        return jsonResponse(
          { error: memErr.message || 'No se pudieron consultar tus familias.' },
          500,
        );
      }

      const groupIds = Array.from(
        new Set((myMemberships ?? []).map((m) => String(m.family_group_id))),
      );

      let deletedGroups = 0;
      let leftGroups = 0;

      if (groupIds.length > 0) {
        const [{ data: groupRows, error: grpErr }, { data: allMembers, error: allMemErr }] =
          await Promise.all([
            supabase.from('family_groups').select('id, created_by').in('id', groupIds),
            supabase.from('family_members').select('family_group_id, user_id').in('family_group_id', groupIds),
          ]);

        if (grpErr || allMemErr) {
          return jsonResponse(
            {
              error:
                grpErr?.message ||
                allMemErr?.message ||
                'No se pudieron comprobar los permisos de tus familias.',
            },
            500,
          );
        }

        const memberCountByGroup = new Map<string, number>();
        for (const row of allMembers ?? []) {
          const gid = String(row.family_group_id);
          memberCountByGroup.set(gid, (memberCountByGroup.get(gid) ?? 0) + 1);
        }

        const groupsToDelete: string[] = [];
        const groupsToLeave: string[] = [];

        for (const g of groupRows ?? []) {
          const gid = String(g.id);
          const createdBy = String(g.created_by || '');
          const count = memberCountByGroup.get(gid) ?? 1;
          if (createdBy === uid || count <= 1) {
            groupsToDelete.push(gid);
          } else {
            groupsToLeave.push(gid);
          }
        }

        if (groupsToDelete.length > 0) {
          // Delete children explicitly first so cleanup works even without ON DELETE CASCADE
          const { error: boxDelErr } = await supabase
            .from('medication_boxes')
            .delete()
            .in('family_group_id', groupsToDelete);
          if (boxDelErr) {
            return jsonResponse(
              { error: boxDelErr.message || 'No se pudieron borrar las cajas.' },
              500,
            );
          }

          const { error: medDelErr } = await supabase
            .from('medications')
            .delete()
            .in('family_group_id', groupsToDelete);
          if (medDelErr) {
            return jsonResponse(
              { error: medDelErr.message || 'No se pudieron borrar los medicamentos.' },
              500,
            );
          }

          const { error: patDelErr } = await supabase
            .from('patients')
            .delete()
            .in('family_group_id', groupsToDelete);
          if (patDelErr) {
            return jsonResponse(
              { error: patDelErr.message || 'No se pudieron borrar los pacientes.' },
              500,
            );
          }

          const { error: grpDelErr } = await supabase
            .from('family_groups')
            .delete()
            .in('id', groupsToDelete);
          if (grpDelErr) {
            return jsonResponse(
              { error: grpDelErr.message || 'No se pudieron borrar tus grupos familiares.' },
              500,
            );
          }
          deletedGroups = groupsToDelete.length;
        }

        if (groupsToLeave.length > 0) {
          const { error: leaveErr } = await supabase
            .from('family_members')
            .delete()
            .eq('user_id', uid)
            .in('family_group_id', groupsToLeave);
          if (leaveErr) {
            return jsonResponse(
              { error: leaveErr.message || 'No se pudo salir de las familias compartidas.' },
              500,
            );
          }
          leftGroups = groupsToLeave.length;
        }
      }

      await clearAllLocalAppStorage({ includeAuth: false });
      return jsonResponse({ ok: true, deletedGroups, leftGroups });
    }

    // DELETE /api/account — atomically wipes all data and deletes auth.users (email, password, name)
    if (path === '/api/account' && method === 'DELETE') {
      const { data: rpcData, error: rpcErr } = await supabase.rpc('delete_my_account');

      if (!rpcErr) {
        await clearAllLocalAppStorage({ includeAuth: true });
        return jsonResponse({ ok: true, result: rpcData ?? null });
      }

      if (isMissingRpcFunctionError(rpcErr)) {
        return jsonResponse(
          {
            error:
              'Para eliminar definitivamente tu cuenta (correo, contraseña y nombre), ejecuta primero el script SQL supabase_rls_hardening.sql en el SQL Editor de Supabase para instalar la función delete_my_account().',
          },
          501,
        );
      }

      return jsonResponse(
        { error: rpcErr.message || 'No se pudo eliminar definitivamente tu cuenta.' },
        500,
      );
    }

    return null;
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : 'Error al comunicarse con Supabase.' },
      500,
    );
  }
}

export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  requireSupabase();

  const urlObj = new URL(input, window.location.origin);
  const method = (init.method || 'GET').toUpperCase();

  // Direct CIMA AEMPS public catalog lookup (no local /api/cima call needed)
  if (method === 'GET' && urlObj.pathname.startsWith('/api/cima/')) {
    const cimaRes = await handleDirectCimaRequest(urlObj);
    if (cimaRes) return cimaRes;
  }

  // Direct Supabase CRUD operations (no local /api/* calls)
  if (input.startsWith('/api/')) {
    let bodyObj: Record<string, unknown> = {};
    if (typeof init.body === 'string' && init.body.trim().startsWith('{')) {
      try {
        bodyObj = JSON.parse(init.body) as Record<string, unknown>;
      } catch {
        bodyObj = {};
      }
    }
    const directRes = await handleDirectSupabaseRequest(urlObj.pathname, method, bodyObj);
    if (directRes) return directRes;
  }

  // Server-side AI document extraction endpoints only (requires server-side GEMINI_API_KEY)
  const isAiExtractEndpoint =
    urlObj.pathname === '/api/ptu/extract' || urlObj.pathname === '/api/health-card/extract';
  if (!isAiExtractEndpoint) {
    return jsonResponse({ error: 'Operación no soportada.' }, 404);
  }

  const token = await getIdToken();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const maxAttempts = 3;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetch(input, { ...init, headers });
      if (
        (response.status === 502 || response.status === 503 || response.status === 504) &&
        attempt < maxAttempts
      ) {
        await new Promise((r) => setTimeout(r, attempt * 700));
        continue;
      }
      return response;
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, attempt * 700));
        continue;
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error('El servidor está ocupado temporalmente. Inténtalo de nuevo en unos segundos.');
}

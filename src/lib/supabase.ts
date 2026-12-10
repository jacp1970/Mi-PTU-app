import {
  createClient,
  type SupabaseClient,
  type User as SupabaseAuthUser,
} from '@supabase/supabase-js';
import {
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

export async function signUpWithEmail(email: string, password: string, displayName: string) {
  const client = requireSupabase();
  const { data, error } = await client.auth.signUp({
    email: email.trim(),
    password,
    options: {
      emailRedirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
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

export async function resendConfirmationEmail(email: string) {
  const client = requireSupabase();
  const { error } = await client.auth.resend({
    type: 'signup',
    email: email.trim(),
    options: {
      emailRedirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
    },
  });
  if (error) throw translateSupabaseAuthError(error.message);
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
  const normalized = code.trim().toUpperCase();
  if (!normalized) return null;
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
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 8; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function mapSupabasePatient(row: Record<string, unknown>): Patient {
  return {
    id: String(row.id),
    familyGroupId: String(row.family_group_id),
    name: String(row.name || ''),
    birthDate: row.birth_date ? String(row.birth_date) : null,
    cipCode: row.cip_code ? String(row.cip_code) : null,
    notes: row.notes ? String(row.notes) : null,
    healthCardUrl: row.health_card_url ? String(row.health_card_url) : null,
    healthCardMime: null,
    healthCardFilename: null,
    createdAt: String(row.created_at || new Date().toISOString()),
  };
}

function mapSupabaseBox(row: Record<string, unknown>): MedicationBox {
  return {
    id: String(row.id),
    medicationId: String(row.medication_id),
    batchCode: String(row.batch_code || ''),
    expiryDate: String(row.expiry_date || ''),
    initialUnits: Number(row.initial_units) || 0,
    remainingUnits: Number(row.remaining_units) || 0,
    createdAt: String(row.created_at || new Date().toISOString()),
  };
}

function mapSupabaseMedication(
  row: Record<string, unknown>,
  boxes: MedicationBox[],
): Medication {
  const rawSchedule = Array.isArray(row.schedule_times)
    ? (row.schedule_times as ScheduleTime[])
    : [];
  return {
    id: String(row.id),
    patientId: String(row.patient_id),
    cnCode: row.cn_code ? String(row.cn_code) : null,
    name: String(row.name || ''),
    activeIngredient: row.active_ingredient ? String(row.active_ingredient) : null,
    dosePerUnit: row.dose_per_unit ? String(row.dose_per_unit) : null,
    indication: row.indication ? String(row.indication) : null,
    discountMode: row.discount_mode === 'manual' ? 'manual' : 'auto',
    scheduleTimes: rawSchedule,
    minStock: Number(row.min_stock) || 10,
    minStockType: row.min_stock_type === 'days' ? 'days' : 'units',
    stockBase: Number(row.stock_base) || 0,
    referenceTimestamp: String(row.reference_timestamp || new Date().toISOString()),
    unitsPerBox: Number(row.units_per_box) || 30,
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

  const { data: boxRows } = await supabase
    .from('medication_boxes')
    .select('*')
    .eq('medication_id', medId);

  const boxes = sortBoxesFEFO((boxRows ?? []).map((b) => mapSupabaseBox(b)));
  const now = new Date();
  const scheduleTimes = Array.isArray(medRow.schedule_times)
    ? (medRow.schedule_times as ScheduleTime[])
    : [];
  const elapsed =
    medRow.discount_mode === 'auto'
      ? calculateElapsedScheduledUnits(scheduleTimes, String(medRow.reference_timestamp), now)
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
        await supabase
          .from('medication_boxes')
          .update({ remaining_units: nextRem })
          .eq('id', box.id);
      }
    }
    const nextStockBase = Math.max(0, roundUnits((Number(medRow.stock_base) || 0) - elapsed));
    const nowIso = now.toISOString();
    await supabase
      .from('medications')
      .update({
        stock_base: nextStockBase,
        reference_timestamp: nowIso,
      })
      .eq('id', medId);
    medRow.stock_base = nextStockBase;
    medRow.reference_timestamp = nowIso;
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
    const code = decodeURIComponent(invitePreviewMatch[1]).toUpperCase();
    const { data: grp } = await supabase
      .from('family_groups')
      .select('id, name, invite_code')
      .eq('invite_code', code)
      .maybeSingle();
    if (!grp) return jsonResponse({ error: 'Invitación no encontrada.' }, 404);
    return jsonResponse({
      group: { id: grp.id, name: grp.name, inviteCode: grp.invite_code },
    });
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

  // GET /api/me
  if (path === '/api/me' && method === 'GET') {
    const userProfile: UserProfile = {
      id: 1,
      uid,
      email: userEmail,
      displayName: userName,
      photoUrl: (authUser.user_metadata?.avatar_url as string | undefined) || null,
    };

    const { data: myMemberships } = await supabase
      .from('family_members')
      .select('*')
      .eq('user_id', uid);

    const groupIds = (myMemberships ?? []).map((m) => String(m.family_group_id));
    if (groupIds.length === 0) {
      return jsonResponse({ user: userProfile, groups: [] });
    }

    const [{ data: groupRows }, { data: allMemberRows }, { data: allPatientRows }] =
      await Promise.all([
        supabase
          .from('family_groups')
          .select('*')
          .in('id', groupIds)
          .order('created_at', { ascending: true }),
        supabase.from('family_members').select('*').in('family_group_id', groupIds),
        supabase.from('patients').select('id, family_group_id').in('family_group_id', groupIds),
      ]);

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
    const inviteCode = generateInviteCode();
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
    await supabase.from('family_members').insert({
      family_group_id: grp.id,
      user_id: uid,
      role: 'admin',
    });
    return jsonResponse(
      {
        group: {
          id: grp.id,
          name: grp.name,
          inviteCode: grp.invite_code,
          createdBy: grp.created_by,
          createdAt: grp.created_at,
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
      const [{ data: grp }, { data: memberRows }, { data: patientRows }] = await Promise.all([
        supabase.from('family_groups').select('*').eq('id', groupId).maybeSingle(),
        supabase.from('family_members').select('*').eq('family_group_id', groupId),
        supabase
          .from('patients')
          .select('*')
          .eq('family_group_id', groupId)
          .order('created_at', { ascending: true }),
      ]);
      if (!grp) return jsonResponse({ error: 'Grupo no encontrado.' }, 404);

      const patientsList = (patientRows ?? []).map((p) =>
        mapSupabasePatient(p as Record<string, unknown>),
      );
      const patientIds = patientsList.map((p) => p.id);

      let medicationsList: Medication[] = [];
      if (patientIds.length > 0) {
        const { data: medRows } = await supabase
          .from('medications')
          .select('*')
          .in('patient_id', patientIds)
          .order('created_at', { ascending: true });
        const medIds = (medRows ?? []).map((m) => String(m.id));
        const { data: boxRows } =
          medIds.length > 0
            ? await supabase.from('medication_boxes').select('*').in('medication_id', medIds)
            : { data: [] };

        const boxesByMed = new Map<string, MedicationBox[]>();
        for (const b of boxRows ?? []) {
          const mapped = mapSupabaseBox(b as Record<string, unknown>);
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
      const { data: grp, error } = await supabase
        .from('family_groups')
        .update({ name })
        .eq('id', groupId)
        .select('*')
        .single();
      if (error || !grp) return jsonResponse({ error: 'No se pudo renombrar.' }, 500);
      return jsonResponse({ group: grp });
    }

    if (method === 'DELETE') {
      const { error } = await supabase.from('family_groups').delete().eq('id', groupId);
      if (error) return jsonResponse({ error: 'No se pudo eliminar la familia.' }, 500);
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
    if (error || !grp) return jsonResponse({ error: 'No se pudo renovar el código.' }, 500);
    return jsonResponse({ group: grp });
  }

  // POST /api/groups/:groupId/leave
  const leaveMatch = /^\/api\/groups\/([^/]+)\/leave$/.exec(path);
  if (leaveMatch && method === 'POST') {
    const groupId = leaveMatch[1];
    await supabase
      .from('family_members')
      .delete()
      .eq('family_group_id', groupId)
      .eq('user_id', uid);
    return jsonResponse({ ok: true });
  }

  // POST /api/invites/:code/accept
  const acceptMatch = /^\/api\/invites\/([^/]+)\/accept$/.exec(path);
  if (acceptMatch && method === 'POST') {
    const code = decodeURIComponent(acceptMatch[1]).toUpperCase();
    const { data: grp } = await supabase
      .from('family_groups')
      .select('*')
      .eq('invite_code', code)
      .maybeSingle();
    if (!grp) return jsonResponse({ error: 'Código de invitación no válido.' }, 404);
    await supabase.from('family_members').upsert(
      {
        family_group_id: grp.id,
        user_id: uid,
        role: 'admin',
      },
      { onConflict: 'family_group_id,user_id' },
    );
    return jsonResponse({
      group: { id: grp.id, name: grp.name, inviteCode: grp.invite_code },
    });
  }

  // POST /api/groups/:groupId/patients
  const createPatientMatch = /^\/api\/groups\/([^/]+)\/patients$/.exec(path);
  if (createPatientMatch && method === 'POST') {
    const groupId = createPatientMatch[1];
    const { data: pat, error } = await supabase
      .from('patients')
      .insert({
        family_group_id: groupId,
        name: String(bodyObj.name || '').trim(),
        birth_date: bodyObj.birthDate ? String(bodyObj.birthDate) : null,
        cip_code: bodyObj.cipCode ? String(bodyObj.cipCode) : null,
        notes: bodyObj.notes ? String(bodyObj.notes) : null,
      })
      .select('*')
      .single();
    if (error || !pat) return jsonResponse({ error: 'No se pudo crear el paciente.' }, 500);
    return jsonResponse({ patient: mapSupabasePatient(pat as Record<string, unknown>) }, 201);
  }

  // PATCH / DELETE /api/patients/:patientId
  const patientMatch = /^\/api\/patients\/([^/]+)$/.exec(path);
  if (patientMatch) {
    const patientId = patientMatch[1];
    if (method === 'PATCH') {
      const { data: pat, error } = await supabase
        .from('patients')
        .update({
          name: String(bodyObj.name || '').trim(),
          birth_date: bodyObj.birthDate ? String(bodyObj.birthDate) : null,
          cip_code: bodyObj.cipCode ? String(bodyObj.cipCode) : null,
          notes: bodyObj.notes ? String(bodyObj.notes) : null,
        })
        .eq('id', patientId)
        .select('*')
        .single();
      if (error || !pat) return jsonResponse({ error: 'No se pudo actualizar paciente.' }, 500);
      return jsonResponse({ patient: mapSupabasePatient(pat as Record<string, unknown>) });
    }
    if (method === 'DELETE') {
      await supabase.from('patients').delete().eq('id', patientId);
      return jsonResponse({ ok: true });
    }
  }

  // GET / DELETE /api/patients/:patientId/health-card
  const patientHcMatch = /^\/api\/patients\/([^/]+)\/health-card$/.exec(path);
  if (patientHcMatch) {
    if (method === 'GET') {
      const { data: pat } = await supabase
        .from('patients')
        .select('health_card_url')
        .eq('id', patientHcMatch[1])
        .maybeSingle();
      if (!pat?.health_card_url) {
        return jsonResponse({ error: 'Tarjeta sanitaria no disponible.' }, 404);
      }
      return fetch(String(pat.health_card_url));
    }
    if (method === 'DELETE') {
      await supabase
        .from('patients')
        .update({ health_card_url: null })
        .eq('id', patientHcMatch[1]);
      return jsonResponse({ ok: true });
    }
  }

  // POST /api/patients/:patientId/medications
  const createMedMatch = /^\/api\/patients\/([^/]+)\/medications$/.exec(path);
  if (createMedMatch && method === 'POST') {
    const patientId = createMedMatch[1];
    const initialBox = bodyObj.initialBox as
      | { batchCode?: string; expiryDate?: string; initialUnits?: number }
      | undefined;
    const initialStock = initialBox ? Number(initialBox.initialUnits) || 0 : 0;

    const { data: medRow, error } = await supabase
      .from('medications')
      .insert({
        patient_id: patientId,
        cn_code: bodyObj.cnCode ? String(bodyObj.cnCode) : null,
        name: String(bodyObj.name || '').trim(),
        active_ingredient: bodyObj.activeIngredient ? String(bodyObj.activeIngredient) : null,
        dose_per_unit: bodyObj.dosePerUnit ? String(bodyObj.dosePerUnit) : null,
        indication: bodyObj.indication ? String(bodyObj.indication) : null,
        discount_mode: bodyObj.discountMode === 'manual' ? 'manual' : 'auto',
        schedule_times: Array.isArray(bodyObj.scheduleTimes) ? bodyObj.scheduleTimes : [],
        min_stock: Number(bodyObj.minStock) || 10,
        min_stock_type: bodyObj.minStockType === 'days' ? 'days' : 'units',
        stock_base: initialStock,
        reference_timestamp: new Date().toISOString(),
        units_per_box: Number(bodyObj.unitsPerBox) || 30,
      })
      .select('*')
      .single();

    if (error || !medRow) {
      return jsonResponse({ error: 'No se pudo crear el medicamento.' }, 500);
    }

    const boxes: MedicationBox[] = [];
    if (initialBox && initialBox.expiryDate && initialStock > 0) {
      const { data: bRow } = await supabase
        .from('medication_boxes')
        .insert({
          medication_id: medRow.id,
          batch_code: String(initialBox.batchCode || 'LOTE-1'),
          expiry_date: String(initialBox.expiryDate),
          initial_units: initialStock,
          remaining_units: initialStock,
        })
        .select('*')
        .single();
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
    const items = Array.isArray(bodyObj.medications) ? bodyObj.medications : [];
    const rowsToInsert = items.map((item: Record<string, unknown>) => ({
      patient_id: patientId,
      cn_code: item.cnCode ? String(item.cnCode) : null,
      name: String(item.name || '').trim(),
      active_ingredient: item.activeIngredient ? String(item.activeIngredient) : null,
      dose_per_unit: item.dosePerUnit ? String(item.dosePerUnit) : null,
      indication: item.indication ? String(item.indication) : null,
      discount_mode: item.discountMode === 'manual' ? 'manual' : 'auto',
      schedule_times: Array.isArray(item.scheduleTimes) ? item.scheduleTimes : [],
      min_stock: Number(item.minStock) || 10,
      min_stock_type: 'units',
      stock_base: 0,
      reference_timestamp: new Date().toISOString(),
      units_per_box: Number(item.unitsPerBox) || 30,
    }));

    const { data: inserted, error } = await supabase
      .from('medications')
      .insert(rowsToInsert)
      .select('*');
    if (error) return jsonResponse({ error: 'No se pudo guardar el PTU.' }, 500);
    return jsonResponse({ medications: inserted ?? [] }, 201);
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
              await supabase
                .from('medication_boxes')
                .update({ remaining_units: nextRem })
                .eq('id', b.id);
            }
          }
        } else if (diff > 0 && boxes.length > 0) {
          const lastBox = boxes[boxes.length - 1];
          await supabase
            .from('medication_boxes')
            .update({ remaining_units: roundUnits(lastBox.remainingUnits + diff) })
            .eq('id', lastBox.id);
        }
      }

      const { data: updated, error } = await supabase
        .from('medications')
        .update({
          cn_code: bodyObj.cnCode !== undefined ? bodyObj.cnCode : medRow.cn_code,
          name: bodyObj.name !== undefined ? String(bodyObj.name).trim() : medRow.name,
          active_ingredient:
            bodyObj.activeIngredient !== undefined
              ? bodyObj.activeIngredient
              : medRow.active_ingredient,
          dose_per_unit:
            bodyObj.dosePerUnit !== undefined ? bodyObj.dosePerUnit : medRow.dose_per_unit,
          indication: bodyObj.indication !== undefined ? bodyObj.indication : medRow.indication,
          discount_mode:
            bodyObj.discountMode !== undefined ? bodyObj.discountMode : medRow.discount_mode,
          schedule_times:
            bodyObj.scheduleTimes !== undefined ? bodyObj.scheduleTimes : medRow.schedule_times,
          min_stock: bodyObj.minStock !== undefined ? Number(bodyObj.minStock) : medRow.min_stock,
          min_stock_type:
            bodyObj.minStockType !== undefined ? bodyObj.minStockType : medRow.min_stock_type,
          units_per_box:
            bodyObj.unitsPerBox !== undefined ? Number(bodyObj.unitsPerBox) : medRow.units_per_box,
          stock_base: nextStockBase,
          reference_timestamp: new Date().toISOString(),
        })
        .eq('id', medId)
        .select('*')
        .single();

      if (error || !updated) {
        return jsonResponse({ error: 'No se pudo actualizar el medicamento.' }, 500);
      }
      return jsonResponse({ medication: updated });
    }

    if (method === 'DELETE') {
      await supabase.from('medications').delete().eq('id', medId);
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
        await supabase
          .from('medication_boxes')
          .update({ remaining_units: nextRem })
          .eq('id', b.id);
      }
    }

    const nextStockBase = Math.max(0, roundUnits((Number(medRow.stock_base) || 0) - amount));
    const { data: updated } = await supabase
      .from('medications')
      .update({
        stock_base: nextStockBase,
        reference_timestamp: new Date().toISOString(),
      })
      .eq('id', medId)
      .select('*')
      .single();

    return jsonResponse({ medication: updated });
  }

  // POST /api/medications/:medicationId/boxes
  const addBoxMatch = /^\/api\/medications\/([^/]+)\/boxes$/.exec(path);
  if (addBoxMatch && method === 'POST') {
    const medId = addBoxMatch[1];
    const initialUnits = Math.max(0.5, Number(bodyObj.initialUnits) || 30);
    const { medRow } = await consolidateMedicationInSupabase(medId);

    const { data: boxRow, error } = await supabase
      .from('medication_boxes')
      .insert({
        medication_id: medId,
        batch_code: String(bodyObj.batchCode || 'LOTE-1').trim(),
        expiry_date: String(bodyObj.expiryDate || ''),
        initial_units: initialUnits,
        remaining_units: initialUnits,
      })
      .select('*')
      .single();

    if (error || !boxRow) return jsonResponse({ error: 'No se pudo añadir la caja.' }, 500);

    const nextStockBase = roundUnits((Number(medRow.stock_base) || 0) + initialUnits);
    await supabase
      .from('medications')
      .update({
        stock_base: nextStockBase,
        reference_timestamp: new Date().toISOString(),
      })
      .eq('id', medId);

    return jsonResponse({ box: mapSupabaseBox(boxRow as Record<string, unknown>) }, 201);
  }

  // DELETE /api/boxes/:boxId
  const delBoxMatch = /^\/api\/boxes\/([^/]+)$/.exec(path);
  if (delBoxMatch && method === 'DELETE') {
    const boxId = delBoxMatch[1];
    const { data: boxRow } = await supabase
      .from('medication_boxes')
      .select('*')
      .eq('id', boxId)
      .maybeSingle();

    if (boxRow) {
      const medId = String(boxRow.medication_id);
      const { medRow } = await consolidateMedicationInSupabase(medId);
      const { data: freshBox } = await supabase
        .from('medication_boxes')
        .select('*')
        .eq('id', boxId)
        .maybeSingle();
      const rem = Number(freshBox?.remaining_units) || 0;
      await supabase.from('medication_boxes').delete().eq('id', boxId);
      const nextStockBase = Math.max(0, roundUnits((Number(medRow.stock_base) || 0) - rem));
      await supabase
        .from('medications')
        .update({
          stock_base: nextStockBase,
          reference_timestamp: new Date().toISOString(),
        })
        .eq('id', medId);
    }
    return jsonResponse({ ok: true });
  }

  return null;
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

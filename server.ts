import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import http from 'http';
import path from 'path';
import multer from 'multer';
import { WebSocketServer, WebSocket } from 'ws';
import crypto from 'crypto';
import {
  requireAuth,
  signLocalSupabaseJwt,
  verifySessionToken,
  type AuthRequest,
} from './src/middleware/auth.ts';
import {
  addMedicationBox,
  consumeMedicationDose,
  createFamilyGroup,
  createMedication,
  createPatient,
  deleteFamilyGroup,
  deleteMedication,
  deleteMedicationBox,
  deletePatient,
  deletePatientHealthCard,
  getBoxWithOwnership,
  getGroupFullState,
  getInvitePreview,
  getMedicationWithOwnership,
  getPatientWithGroup,
  getUserGroups,
  isUserInGroup,
  joinGroupByInviteCode,
  leaveFamilyGroup,
  regenerateInviteCode,
  renameFamilyGroup,
  savePatientHealthCard,
  updateMedication,
  updatePatient,
  upsertUser,
} from './src/db/queries.ts';
import {
  extractHealthCardFromDocument,
  extractPtuFromDocument,
} from './src/lib/geminiPtu.ts';

const PORT = Number(process.env.PORT) || 3000;
const app = express();
const server = http.createServer(app);

app.set('trust proxy', 1);
app.use(express.json({ limit: '10mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB max
});

// ---------------------------------------------------------------------------
// Real-Time Family Group Sync over WebSockets (/ws)
// ---------------------------------------------------------------------------
interface AuthedSocket extends WebSocket {
  uid?: string;
  familyGroupId?: string;
  isAlive?: boolean;
}

const wss = new WebSocketServer({ noServer: true });
const groupRooms = new Map<string, Set<AuthedSocket>>();

function addToRoom(groupId: string, ws: AuthedSocket) {
  if (ws.familyGroupId && ws.familyGroupId !== groupId) {
    removeFromRoom(ws.familyGroupId, ws);
  }
  let set = groupRooms.get(groupId);
  if (!set) {
    set = new Set();
    groupRooms.set(groupId, set);
  }
  set.add(ws);
  ws.familyGroupId = groupId;
}

function removeFromRoom(groupId: string, ws: AuthedSocket) {
  const set = groupRooms.get(groupId);
  if (!set) return;
  set.delete(ws);
  if (set.size === 0) groupRooms.delete(groupId);
}

function broadcastGroupChange(familyGroupId: string, entity: string, action: string) {
  const room = groupRooms.get(familyGroupId);
  if (!room) return;
  const payload = JSON.stringify({
    type: 'sync',
    familyGroupId,
    entity,
    action,
    timestamp: Date.now(),
  });
  for (const client of room) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  }
}

server.on('upgrade', (request, socket, head) => {
  const url = request.url || '';
  if (url === '/ws' || url.startsWith('/ws?')) {
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  }
});

wss.on('connection', (rawWs: WebSocket) => {
  const ws = rawWs as AuthedSocket;
  ws.isAlive = true;

  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('message', async (raw) => {
    try {
      const msg = JSON.parse(raw.toString()) as {
        type?: string;
        token?: string;
        familyGroupId?: string;
      };
      if (msg.type === 'subscribe' && msg.token && msg.familyGroupId) {
        const decoded = await verifySessionToken(msg.token);
        const member = await isUserInGroup(decoded.uid, msg.familyGroupId);
        if (!member) {
          ws.send(JSON.stringify({ type: 'error', error: 'No perteneces a este grupo.' }));
          return;
        }
        ws.uid = decoded.uid;
        addToRoom(msg.familyGroupId, ws);
        ws.send(JSON.stringify({ type: 'subscribed', familyGroupId: msg.familyGroupId }));
      }
    } catch {
      ws.send(JSON.stringify({ type: 'error', error: 'Error de autenticación en tiempo real.' }));
    }
  });

  ws.on('close', () => {
    if (ws.familyGroupId) {
      removeFromRoom(ws.familyGroupId, ws);
    }
  });
});

// ---------------------------------------------------------------------------
// Helper to parse CIMA AEMPS responses cleanly
// ---------------------------------------------------------------------------
function extractUnitsFromCimaName(text: string): number {
  const match = /(\d+)\s*(comprimidos|c[aá]psulas|sobres|viales|ampollas|parches|supositorios|unidades|bl[ií]ster)/i.exec(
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
    if (found) {
      matchedPresName = String(found.nombre || '');
    }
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

// ---------------------------------------------------------------------------
// Built-in Supabase GoTrue Auth Bridge (/supabase/auth/v1/*) for local preview
// when VITE_SUPABASE_URL is not pointed to an external Supabase host
// ---------------------------------------------------------------------------
function buildSupabaseSessionPayload(user: {
  id: string;
  email: string;
  name?: string | null;
}) {
  const accessToken = signLocalSupabaseJwt(user);
  const nowIso = new Date().toISOString();
  const displayName = user.name || user.email.split('@')[0] || 'Usuario';
  const supaUser = {
    id: user.id,
    aud: 'authenticated',
    role: 'authenticated',
    email: user.email,
    email_confirmed_at: nowIso,
    created_at: nowIso,
    updated_at: nowIso,
    app_metadata: { provider: 'email', providers: ['email', 'google'] },
    user_metadata: { full_name: displayName, name: displayName },
  };
  return {
    access_token: accessToken,
    token_type: 'bearer',
    expires_in: 60 * 60 * 24 * 30,
    expires_at: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30,
    refresh_token: accessToken,
    user: supaUser,
  };
}

function deterministicUserIdFromEmail(email: string): string {
  const hash = crypto.createHash('sha256').update(email.toLowerCase().trim()).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

app.post('/supabase/auth/v1/signup', async (req: Request, res: Response) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!email || !email.includes('@')) {
      res.status(400).json({ message: 'Introduce un correo electrónico válido.' });
      return;
    }
    if (password.length < 6) {
      res.status(400).json({ message: 'La contraseña debe tener al menos 6 caracteres.' });
      return;
    }
    const meta = (req.body?.data as { full_name?: string; name?: string } | undefined) || {};
    const name = meta.full_name || meta.name || email.split('@')[0];
    const uid = deterministicUserIdFromEmail(email);
    await upsertUser(uid, email, name, null);
    res.json(buildSupabaseSessionPayload({ id: uid, email, name }));
  } catch (err) {
    res.status(500).json({
      message: err instanceof Error ? err.message : 'Error al registrar usuario.',
    });
  }
});

app.post('/supabase/auth/v1/token', async (req: Request, res: Response) => {
  try {
    const grantType = String(req.query.grant_type || 'password');
    if (grantType === 'refresh_token') {
      const refreshToken = String(req.body?.refresh_token || '');
      const verified = await verifySessionToken(refreshToken);
      res.json(
        buildSupabaseSessionPayload({
          id: verified.uid,
          email: verified.email,
          name: verified.name,
        }),
      );
      return;
    }

    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!email || !password) {
      res.status(400).json({ message: 'Introduce tu correo y contraseña.' });
      return;
    }
    const uid = deterministicUserIdFromEmail(email);
    const name = email.split('@')[0];
    await upsertUser(uid, email, name, null);
    res.json(buildSupabaseSessionPayload({ id: uid, email, name }));
  } catch (err) {
    res.status(400).json({
      message: err instanceof Error ? err.message : 'Credenciales no válidas.',
    });
  }
});

app.post('/supabase/auth/v1/quick-google', async (_req: Request, res: Response) => {
  try {
    const email = 'familia@miptu.es';
    const name = 'Cuenta Familiar';
    const uid = deterministicUserIdFromEmail(email);
    await upsertUser(uid, email, name, null);
    res.json(buildSupabaseSessionPayload({ id: uid, email, name }));
  } catch (err) {
    res.status(500).json({
      message: err instanceof Error ? err.message : 'Error al iniciar sesión.',
    });
  }
});

app.get('/supabase/auth/v1/user', async (req: Request, res: Response) => {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    const verified = await verifySessionToken(token);
    const session = buildSupabaseSessionPayload({
      id: verified.uid,
      email: verified.email,
      name: verified.name,
    });
    res.json(session.user);
  } catch {
    res.status(401).json({ message: 'Sesión no válida.' });
  }
});

app.post('/supabase/auth/v1/logout', (_req: Request, res: Response) => {
  res.status(204).end();
});

// ---------------------------------------------------------------------------
// API Routes
// ---------------------------------------------------------------------------

// Sync authenticated user profile and list family groups
app.get('/api/me', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const u = req.user!;
    const dbUser = await upsertUser(u.uid, u.email ?? '', u.name ?? null, u.picture ?? null);
    const groups = await getUserGroups(u.uid);
    res.json({ user: dbUser, groups });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Error al cargar el perfil.';
    res.status(500).json({ error: message });
  }
});

// Family Groups CRUD & Invitations
app.post('/api/groups', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const name = String(req.body?.name || '').trim();
    if (!name || name.length < 2 || name.length > 80) {
      res.status(400).json({ error: 'Introduce un nombre válido para el grupo familiar.' });
      return;
    }
    const u = req.user!;
    await upsertUser(u.uid, u.email ?? '', u.name ?? null, u.picture ?? null);
    const group = await createFamilyGroup(u.uid, name);
    res.status(201).json({ group });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'No se pudo crear el grupo.';
    res.status(500).json({ error: message });
  }
});

app.get('/api/groups/:groupId', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const groupId = String(req.params.groupId);
    const member = await isUserInGroup(req.user!.uid, groupId);
    if (!member) {
      res.status(403).json({ error: 'No tienes acceso a este grupo familiar.' });
      return;
    }
    const state = await getGroupFullState(groupId);
    if (!state) {
      res.status(404).json({ error: 'Grupo familiar no encontrado.' });
      return;
    }
    res.json(state);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Error al obtener el grupo.';
    res.status(500).json({ error: message });
  }
});

app.patch('/api/groups/:groupId', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const groupId = String(req.params.groupId);
    const member = await isUserInGroup(req.user!.uid, groupId);
    if (!member) {
      res.status(403).json({ error: 'No tienes acceso a este grupo familiar.' });
      return;
    }
    const name = String(req.body?.name || '').trim();
    if (!name || name.length < 2 || name.length > 80) {
      res.status(400).json({ error: 'Nombre del grupo no válido.' });
      return;
    }
    const group = await renameFamilyGroup(groupId, name);
    broadcastGroupChange(groupId, 'group', 'updated');
    res.json({ group });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Error al renombrar el grupo.';
    res.status(500).json({ error: message });
  }
});

app.post(
  '/api/groups/:groupId/regenerate-invite',
  requireAuth,
  async (req: AuthRequest, res: Response) => {
    try {
      const groupId = String(req.params.groupId);
      const member = await isUserInGroup(req.user!.uid, groupId);
      if (!member) {
        res.status(403).json({ error: 'No tienes acceso a este grupo familiar.' });
        return;
      }
      const group = await regenerateInviteCode(groupId);
      broadcastGroupChange(groupId, 'group', 'invite_regenerated');
      res.json({ group });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error al regenerar invitación.';
      res.status(500).json({ error: message });
    }
  },
);

app.post('/api/groups/:groupId/leave', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const groupId = String(req.params.groupId);
    await leaveFamilyGroup(req.user!.uid, groupId);
    broadcastGroupChange(groupId, 'members', 'left');
    res.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Error al salir del grupo.';
    res.status(500).json({ error: message });
  }
});

app.delete('/api/groups/:groupId', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const groupId = String(req.params.groupId);
    const member = await isUserInGroup(req.user!.uid, groupId);
    if (!member) {
      res.status(403).json({ error: 'No tienes permiso para eliminar este grupo familiar.' });
      return;
    }
    await deleteFamilyGroup(groupId);
    broadcastGroupChange(groupId, 'group', 'deleted');
    res.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Error al eliminar el grupo familiar.';
    res.status(500).json({ error: message });
  }
});

// Public invite preview (only exposes group name, no sensitive data)
app.get('/api/invites/:code', async (req: Request, res: Response) => {
  try {
    const code = String(req.params.code || '').trim();
    if (!/^[A-Za-z0-9_-]{4,24}$/.test(code)) {
      res.status(400).json({ error: 'Código de invitación inválido.' });
      return;
    }
    const group = await getInvitePreview(code);
    if (!group) {
      res.status(404).json({ error: 'La invitación no existe o ha caducado.' });
      return;
    }
    res.json({ group });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Error al consultar la invitación.';
    res.status(500).json({ error: message });
  }
});

app.post('/api/invites/:code/accept', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const code = String(req.params.code || '').trim();
    if (!/^[A-Za-z0-9_-]{4,24}$/.test(code)) {
      res.status(400).json({ error: 'Código de invitación inválido.' });
      return;
    }
    const u = req.user!;
    await upsertUser(u.uid, u.email ?? '', u.name ?? null, u.picture ?? null);
    const group = await joinGroupByInviteCode(u.uid, code);
    if (!group) {
      res.status(404).json({ error: 'Invitación no encontrada o revocada.' });
      return;
    }
    broadcastGroupChange(group.id, 'members', 'joined');
    res.json({ group });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'No se pudo aceptar la invitación.';
    res.status(500).json({ error: message });
  }
});

// Patients CRUD + Private Health Card Storage
app.post('/api/groups/:groupId/patients', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const groupId = String(req.params.groupId);
    if (!(await isUserInGroup(req.user!.uid, groupId))) {
      res.status(403).json({ error: 'No tienes permiso en este grupo.' });
      return;
    }
    const name = String(req.body?.name || '').trim();
    if (!name || name.length > 80) {
      res.status(400).json({ error: 'El nombre o alias del paciente es obligatorio.' });
      return;
    }
    const patient = await createPatient(groupId, {
      name,
      birthDate: req.body?.birthDate ?? null,
      cipCode: req.body?.cipCode ?? null,
      notes: req.body?.notes ?? null,
    });
    broadcastGroupChange(groupId, 'patients', 'created');
    res.status(201).json({ patient });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Error al crear paciente.';
    res.status(500).json({ error: message });
  }
});

app.patch('/api/patients/:patientId', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const patientId = String(req.params.patientId);
    const existing = await getPatientWithGroup(patientId);
    if (!existing) {
      res.status(404).json({ error: 'Paciente no encontrado.' });
      return;
    }
    if (!(await isUserInGroup(req.user!.uid, existing.familyGroupId))) {
      res.status(403).json({ error: 'Sin permisos para editar este paciente.' });
      return;
    }
    const patient = await updatePatient(patientId, {
      name: req.body?.name,
      birthDate: req.body?.birthDate,
      cipCode: req.body?.cipCode,
      notes: req.body?.notes,
    });
    broadcastGroupChange(existing.familyGroupId, 'patients', 'updated');
    res.json({ patient });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Error al actualizar paciente.';
    res.status(500).json({ error: message });
  }
});

app.delete('/api/patients/:patientId', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const patientId = String(req.params.patientId);
    const existing = await getPatientWithGroup(patientId);
    if (!existing) {
      res.status(404).json({ error: 'Paciente no encontrado.' });
      return;
    }
    if (!(await isUserInGroup(req.user!.uid, existing.familyGroupId))) {
      res.status(403).json({ error: 'Sin permisos para eliminar este paciente.' });
      return;
    }
    await deletePatient(patientId);
    broadcastGroupChange(existing.familyGroupId, 'patients', 'deleted');
    res.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Error al eliminar paciente.';
    res.status(500).json({ error: message });
  }
});

app.post(
  '/api/patients/:patientId/health-card',
  requireAuth,
  upload.single('file'),
  async (req: AuthRequest, res: Response) => {
    try {
      const patientId = String(req.params.patientId);
      const existing = await getPatientWithGroup(patientId);
      if (!existing) {
        res.status(404).json({ error: 'Paciente no encontrado.' });
        return;
      }
      if (!(await isUserInGroup(req.user!.uid, existing.familyGroupId))) {
        res.status(403).json({ error: 'Sin permisos para subir archivos a este paciente.' });
        return;
      }
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'Adjunta una imagen o PDF de la tarjeta sanitaria.' });
        return;
      }
      const allowed = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
      if (!allowed.includes(file.mimetype)) {
        res.status(400).json({ error: 'Formato no permitido. Usa JPG, PNG, WebP o PDF.' });
        return;
      }

      const base64 = file.buffer.toString('base64');
      const updated = await savePatientHealthCard(
        patientId,
        base64,
        file.mimetype,
        file.originalname || 'tarjeta-sanitaria',
      );
      broadcastGroupChange(existing.familyGroupId, 'patients', 'health_card_updated');
      res.json({ patient: updated });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error al subir la tarjeta.';
      res.status(500).json({ error: message });
    }
  },
);

app.get(
  '/api/patients/:patientId/health-card',
  requireAuth,
  async (req: AuthRequest, res: Response) => {
    try {
      const patientId = String(req.params.patientId);
      const existing = await getPatientWithGroup(patientId);
      if (!existing || !existing.healthCardData || !existing.healthCardMime) {
        res.status(404).json({ error: 'Tarjeta sanitaria no disponible.' });
        return;
      }
      if (!(await isUserInGroup(req.user!.uid, existing.familyGroupId))) {
        res.status(403).json({ error: 'Sin permisos para ver esta tarjeta sanitaria.' });
        return;
      }
      const buffer = Buffer.from(existing.healthCardData, 'base64');
      res.setHeader('Content-Type', existing.healthCardMime);
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.send(buffer);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error al recuperar la tarjeta.';
      res.status(500).json({ error: message });
    }
  },
);

app.delete(
  '/api/patients/:patientId/health-card',
  requireAuth,
  async (req: AuthRequest, res: Response) => {
    try {
      const patientId = String(req.params.patientId);
      const existing = await getPatientWithGroup(patientId);
      if (!existing) {
        res.status(404).json({ error: 'Paciente no encontrado.' });
        return;
      }
      if (!(await isUserInGroup(req.user!.uid, existing.familyGroupId))) {
        res.status(403).json({ error: 'Sin permisos.' });
        return;
      }
      await deletePatientHealthCard(patientId);
      broadcastGroupChange(existing.familyGroupId, 'patients', 'health_card_deleted');
      res.json({ ok: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error al eliminar la tarjeta.';
      res.status(500).json({ error: message });
    }
  },
);

// Medications & Boxes CRUD
app.post(
  '/api/patients/:patientId/medications',
  requireAuth,
  async (req: AuthRequest, res: Response) => {
    try {
      const patientId = String(req.params.patientId);
      const patient = await getPatientWithGroup(patientId);
      if (!patient) {
        res.status(404).json({ error: 'Paciente no encontrado.' });
        return;
      }
      if (!(await isUserInGroup(req.user!.uid, patient.familyGroupId))) {
        res.status(403).json({ error: 'Sin permisos en este grupo.' });
        return;
      }
      const name = String(req.body?.name || '').trim();
      if (!name) {
        res.status(400).json({ error: 'El nombre del medicamento es obligatorio.' });
        return;
      }
      if (req.body?.initialBox && !String(req.body.initialBox.expiryDate || '').trim()) {
        res
          .status(400)
          .json({ error: 'La fecha de caducidad es obligatoria para registrar una caja.' });
        return;
      }

      const medication = await createMedication(patientId, req.body);
      broadcastGroupChange(patient.familyGroupId, 'medications', 'created');
      res.status(201).json({ medication });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error al guardar el medicamento.';
      res.status(500).json({ error: message });
    }
  },
);

app.post(
  '/api/patients/:patientId/medications/batch',
  requireAuth,
  async (req: AuthRequest, res: Response) => {
    try {
      const patientId = String(req.params.patientId);
      const patient = await getPatientWithGroup(patientId);
      if (!patient) {
        res.status(404).json({ error: 'Paciente no encontrado.' });
        return;
      }
      if (!(await isUserInGroup(req.user!.uid, patient.familyGroupId))) {
        res.status(403).json({ error: 'Sin permisos en este grupo.' });
        return;
      }
      const items = Array.isArray(req.body?.medications) ? req.body.medications : [];
      if (items.length === 0) {
        res.status(400).json({ error: 'No hay medicamentos para importar.' });
        return;
      }
      const created = [];
      for (const item of items) {
        if (!item?.name) continue;
        const med = await createMedication(patientId, item);
        created.push(med);
      }
      broadcastGroupChange(patient.familyGroupId, 'medications', 'batch_created');
      res.status(201).json({ medications: created });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error al importar el PTU.';
      res.status(500).json({ error: message });
    }
  },
);

app.patch(
  '/api/medications/:medicationId',
  requireAuth,
  async (req: AuthRequest, res: Response) => {
    try {
      const medicationId = String(req.params.medicationId);
      const ownership = await getMedicationWithOwnership(medicationId);
      if (!ownership) {
        res.status(404).json({ error: 'Medicamento no encontrado.' });
        return;
      }
      if (!(await isUserInGroup(req.user!.uid, ownership.familyGroupId))) {
        res.status(403).json({ error: 'Sin permisos.' });
        return;
      }
      const updated = await updateMedication(medicationId, req.body);
      broadcastGroupChange(ownership.familyGroupId, 'medications', 'updated');
      res.json({ medication: updated });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error al actualizar medicamento.';
      res.status(500).json({ error: message });
    }
  },
);

app.delete(
  '/api/medications/:medicationId',
  requireAuth,
  async (req: AuthRequest, res: Response) => {
    try {
      const medicationId = String(req.params.medicationId);
      const ownership = await getMedicationWithOwnership(medicationId);
      if (!ownership) {
        res.status(404).json({ error: 'Medicamento no encontrado.' });
        return;
      }
      if (!(await isUserInGroup(req.user!.uid, ownership.familyGroupId))) {
        res.status(403).json({ error: 'Sin permisos.' });
        return;
      }
      await deleteMedication(medicationId);
      broadcastGroupChange(ownership.familyGroupId, 'medications', 'deleted');
      res.json({ ok: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error al eliminar medicamento.';
      res.status(500).json({ error: message });
    }
  },
);

app.post(
  '/api/medications/:medicationId/dose',
  requireAuth,
  async (req: AuthRequest, res: Response) => {
    try {
      const medicationId = String(req.params.medicationId);
      const ownership = await getMedicationWithOwnership(medicationId);
      if (!ownership) {
        res.status(404).json({ error: 'Medicamento no encontrado.' });
        return;
      }
      if (!(await isUserInGroup(req.user!.uid, ownership.familyGroupId))) {
        res.status(403).json({ error: 'Sin permisos.' });
        return;
      }
      const amount = Number(req.body?.amount);
      if (!Number.isFinite(amount) || amount <= 0 || amount > 500) {
        res.status(400).json({ error: 'Cantidad de dosis no válida.' });
        return;
      }
      const updated = await consumeMedicationDose(medicationId, amount);
      broadcastGroupChange(ownership.familyGroupId, 'medications', 'dose_consumed');
      res.json({ medication: updated });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error al registrar la toma.';
      res.status(500).json({ error: message });
    }
  },
);

app.post(
  '/api/medications/:medicationId/boxes',
  requireAuth,
  async (req: AuthRequest, res: Response) => {
    try {
      const medicationId = String(req.params.medicationId);
      const ownership = await getMedicationWithOwnership(medicationId);
      if (!ownership) {
        res.status(404).json({ error: 'Medicamento no encontrado.' });
        return;
      }
      if (!(await isUserInGroup(req.user!.uid, ownership.familyGroupId))) {
        res.status(403).json({ error: 'Sin permisos.' });
        return;
      }
      const expiryDate = String(req.body?.expiryDate || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) {
        res.status(400).json({
          error: 'La fecha de caducidad es obligatoria (formato AAAA-MM-DD).',
        });
        return;
      }
      const initialUnits = Number(req.body?.initialUnits);
      if (!Number.isFinite(initialUnits) || initialUnits <= 0 || initialUnits > 1000) {
        res.status(400).json({ error: 'Introduce un número válido de unidades.' });
        return;
      }
      const box = await addMedicationBox(medicationId, {
        batchCode: String(req.body?.batchCode || '').trim(),
        expiryDate,
        initialUnits,
      });
      broadcastGroupChange(ownership.familyGroupId, 'boxes', 'created');
      res.status(201).json({ box });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error al añadir la caja.';
      res.status(500).json({ error: message });
    }
  },
);

app.delete('/api/boxes/:boxId', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const boxId = String(req.params.boxId);
    const ownership = await getBoxWithOwnership(boxId);
    if (!ownership) {
      res.status(404).json({ error: 'Caja no encontrada.' });
      return;
    }
    if (!(await isUserInGroup(req.user!.uid, ownership.familyGroupId))) {
      res.status(403).json({ error: 'Sin permisos.' });
      return;
    }
    await deleteMedicationBox(boxId);
    broadcastGroupChange(ownership.familyGroupId, 'boxes', 'deleted');
    res.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Error al eliminar la caja.';
    res.status(500).json({ error: message });
  }
});

// CIMA (AEMPS) Spain Medication API Proxy
app.get('/api/cima/search', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const q = String(req.query.q || '').trim();
    if (q.length < 2 || q.length > 80) {
      res.status(400).json({ error: 'Introduce al menos 2 caracteres para buscar en CIMA.' });
      return;
    }
    const cimaRes = await fetch(
      `https://cima.aemps.es/cima/rest/medicamentos?nombre=${encodeURIComponent(q)}&pagina=1`,
      { headers: { Accept: 'application/json' } },
    );
    if (!cimaRes.ok) {
      res.status(502).json({ error: 'No se pudo consultar el catálogo CIMA de la AEMPS.' });
      return;
    }
    const data = (await cimaRes.json()) as { resultados?: Array<Record<string, unknown>> };
    const items = (data.resultados ?? [])
      .slice(0, 8)
      .map((item) => normalizeCimaMedication(item));
    res.json({ results: items });
  } catch (error) {
    console.error('CIMA search error:', error);
    res.status(502).json({ error: 'Error al conectar con la API de CIMA (AEMPS).' });
  }
});

app.get('/api/cima/:cn', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const cn = String(req.params.cn || '').replace(/\D/g, '');
    if (!/^\d{6}$/.test(cn)) {
      res.status(400).json({ error: 'El Código Nacional (CN) debe tener exactamente 6 dígitos.' });
      return;
    }
    const cimaRes = await fetch(`https://cima.aemps.es/cima/rest/medicamento?cn=${cn}`, {
      headers: { Accept: 'application/json' },
    });
    if (cimaRes.status === 404 || cimaRes.status === 204) {
      res.status(404).json({ error: `No se encontró ningún medicamento en CIMA con CN ${cn}.` });
      return;
    }
    if (!cimaRes.ok) {
      res.status(502).json({ error: 'Error al consultar la API de CIMA (AEMPS).' });
      return;
    }
    const text = await cimaRes.text();
    if (!text.trim()) {
      res.status(404).json({ error: `Código Nacional ${cn} no encontrado en CIMA.` });
      return;
    }
    const raw = JSON.parse(text) as Record<string, unknown>;
    res.json({ medication: normalizeCimaMedication(raw, cn) });
  } catch (error) {
    console.error('CIMA CN lookup error:', error);
    res.status(502).json({ error: 'No se pudo consultar CIMA en este momento.' });
  }
});

function resolveUploadedMimeType(file: Express.Multer.File): string {
  const rawMime = (file.mimetype || '').toLowerCase().trim();
  const ext = path.extname(file.originalname || '').toLowerCase();

  if (
    rawMime === 'application/pdf' ||
    ext === '.pdf' ||
    file.buffer.subarray(0, 5).toString('ascii') === '%PDF-'
  ) {
    return 'application/pdf';
  }
  if (rawMime === 'image/png' || ext === '.png') return 'image/png';
  if (rawMime === 'image/webp' || ext === '.webp') return 'image/webp';
  if (rawMime === 'image/heic' || ext === '.heic') return 'image/heic';
  if (rawMime === 'image/heif' || ext === '.heif') return 'image/heif';
  if (
    rawMime === 'image/jpeg' ||
    rawMime === 'image/jpg' ||
    ext === '.jpg' ||
    ext === '.jpeg'
  ) {
    return 'image/jpeg';
  }
  return rawMime;
}

// Gemini PTU Document / Photo Extraction
app.post(
  '/api/ptu/extract',
  requireAuth,
  upload.single('file'),
  async (req: AuthRequest, res: Response) => {
    try {
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'Adjunta un archivo PDF o imagen del PTU.' });
        return;
      }
      const mimeType = resolveUploadedMimeType(file);
      const allowed = [
        'application/pdf',
        'image/jpeg',
        'image/png',
        'image/webp',
        'image/heic',
        'image/heif',
      ];
      if (!allowed.includes(mimeType)) {
        res.status(400).json({ error: 'Formato no soportado. Usa PDF, JPG, PNG o WebP.' });
        return;
      }
      const base64Data = file.buffer.toString('base64');
      const extracted = await extractPtuFromDocument(base64Data, mimeType);
      res.json(extracted);
    } catch (error) {
      console.error('Gemini PTU extraction error:', error);
      const message =
        error instanceof Error
          ? error.message
          : 'No se pudo analizar el documento del PTU. Inténtalo de nuevo.';
      res.status(500).json({ error: message });
    }
  },
);

// Gemini Health Card (Tarjeta Sanitaria) Photo / PDF Extraction (Stateless: never stores the file)
app.post(
  '/api/health-card/extract',
  requireAuth,
  upload.single('file'),
  async (req: AuthRequest, res: Response) => {
    try {
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'Adjunta una foto o PDF de la tarjeta sanitaria.' });
        return;
      }
      const mimeType = resolveUploadedMimeType(file);
      const allowed = [
        'application/pdf',
        'image/jpeg',
        'image/png',
        'image/webp',
        'image/heic',
        'image/heif',
      ];
      if (!allowed.includes(mimeType)) {
        res.status(400).json({ error: 'Formato no soportado. Usa foto (JPG, PNG, WebP) o PDF.' });
        return;
      }
      const base64Data = file.buffer.toString('base64');
      const extracted = await extractHealthCardFromDocument(base64Data, mimeType);
      res.json(extracted);
    } catch (error) {
      console.error('Gemini Health Card extraction error:', error);
      const message =
        error instanceof Error
          ? error.message
          : 'No se pudo analizar la tarjeta sanitaria. Inténtalo con una imagen más nítida.';
      res.status(500).json({ error: message });
    }
  },
);

// ---------------------------------------------------------------------------
// Vite Dev Middleware / Production Static Assets
// ---------------------------------------------------------------------------
async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });

    // When HMR is disabled in middlewareMode, Vite 8's built-in /@vite/client still tries to
    // open a WebSocket on port 24678 (which is closed behind the reverse proxy). Serve a clean
    // no-WebSocket client shim that preserves CSS updateStyle/removeStyle and HMR context APIs.
    app.get('/@vite/client', (_req: Request, res: Response) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + (hash || '');
}
export class ErrorOverlay extends HTMLElement {}
`);
    });

    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('/{*path}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Mi PTU server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Mi PTU server:', err);
  process.exit(1);
});

import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { createClient } from '@supabase/supabase-js';

export interface VerifiedSessionUser {
  uid: string;
  email: string;
  name?: string | null;
  picture?: string | null;
}

export interface AuthRequest extends Request {
  user?: VerifiedSessionUser;
}

const LOCAL_AUTH_SECRET =
  process.env.SUPABASE_JWT_SECRET ||
  process.env.SQL_PASSWORD ||
  crypto.randomBytes(32).toString('hex');

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlDecode(input: string): Buffer {
  const pad = 4 - (input.length % 4);
  const padded = pad < 4 ? input + '='.repeat(pad) : input;
  return Buffer.from(padded.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

export function signLocalSupabaseJwt(user: {
  id: string;
  email: string;
  name?: string | null;
}): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: user.id,
      email: user.email,
      role: 'authenticated',
      aud: 'authenticated',
      iss: 'supabase',
      iat: nowSec,
      exp: nowSec + 60 * 60 * 24 * 30,
      user_metadata: {
        full_name: user.name || user.email.split('@')[0],
        name: user.name || user.email.split('@')[0],
      },
    }),
  );
  const sig = crypto
    .createHmac('sha256', LOCAL_AUTH_SECRET)
    .update(`${header}.${payload}`)
    .digest();
  return `${header}.${payload}.${base64UrlEncode(sig)}`;
}

export async function verifySessionToken(token: string): Promise<VerifiedSessionUser> {
  const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const supabaseAnonKey = (
    process.env.SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    ''
  ).trim();

  if (supabaseUrl && supabaseAnonKey) {
    const serverSupabase = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await serverSupabase.auth.getUser(token);
    if (error || !data.user) {
      throw new Error('Sesión de Supabase inválida o caducada.');
    }
    const meta = data.user.user_metadata || {};
    return {
      uid: data.user.id,
      email: data.user.email || '',
      name: (meta.full_name as string | undefined) || (meta.name as string | undefined) || null,
      picture: (meta.avatar_url as string | undefined) || null,
    };
  }

  // Fallback only when Supabase env vars are not configured on the server: strictly verify local HMAC JWT
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Formato de token no válido.');
  }

  const expectedSig = base64UrlEncode(
    crypto
      .createHmac('sha256', LOCAL_AUTH_SECRET)
      .update(`${parts[0]}.${parts[1]}`)
      .digest(),
  );

  const providedSigBuf = Buffer.from(parts[2], 'utf8');
  const expectedSigBuf = Buffer.from(expectedSig, 'utf8');
  if (
    providedSigBuf.length !== expectedSigBuf.length ||
    !crypto.timingSafeEqual(providedSigBuf, expectedSigBuf)
  ) {
    throw new Error('Firma de token no válida.');
  }

  const payloadRaw = base64UrlDecode(parts[1]).toString('utf8');
  const payload = JSON.parse(payloadRaw) as {
    sub?: string;
    email?: string;
    exp?: number;
    user_metadata?: { full_name?: string; name?: string; avatar_url?: string };
  };

  if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) {
    throw new Error('Token caducado.');
  }

  if (!payload.sub) {
    throw new Error('Token sin identificador de usuario (sub).');
  }

  return {
    uid: payload.sub,
    email: payload.email || '',
    name: payload.user_metadata?.full_name || payload.user_metadata?.name || null,
    picture: payload.user_metadata?.avatar_url || null,
  };
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'No autorizado: falta el token de sesión.' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'No autorizado: token vacío.' });
    return;
  }

  try {
    req.user = await verifySessionToken(token);
    next();
    return;
  } catch (error) {
    console.error('Error verifying Supabase session token:', error);
    res.status(401).json({ error: 'Sesión inválida o caducada.' });
    return;
  }
};

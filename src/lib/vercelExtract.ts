import { createClient } from '@supabase/supabase-js';
import {
  extractHealthCardFromDocument,
  extractPtuFromDocument,
} from './geminiPtu';

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
]);

const HEIF_BRANDS = new Set([
  'heic',
  'heix',
  'hevc',
  'hevx',
  'mif1',
  'msf1',
  'heim',
  'heis',
]);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function detectMimeTypeFromBuffer(buffer: Buffer, fileName: string, declaredType: string): string {
  // Check magic bytes first so we never blindly trust client-declared MIME types
  if (
    buffer.length >= 5 &&
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46 &&
    buffer[4] === 0x2d
  ) {
    return 'application/pdf';
  }

  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buffer.subarray(8, 12).toString('ascii').toLowerCase();
    if (HEIF_BRANDS.has(brand)) {
      return brand.startsWith('heic') || brand.startsWith('heix') ? 'image/heic' : 'image/heif';
    }
  }

  // Fallback for HEIC/HEIF variants whose ftyp brand sits deeper in the compatible brands list
  const normalizedDeclared = declaredType.trim().toLowerCase();
  const normalizedName = fileName.trim().toLowerCase();
  if (
    buffer.length >= 12 &&
    buffer.subarray(4, 8).toString('ascii') === 'ftyp' &&
    (normalizedDeclared === 'image/heic' ||
      normalizedDeclared === 'image/heif' ||
      normalizedName.endsWith('.heic') ||
      normalizedName.endsWith('.heif'))
  ) {
    return normalizedDeclared === 'image/heif' || normalizedName.endsWith('.heif')
      ? 'image/heif'
      : 'image/heic';
  }

  return '';
}

async function verifySupabaseBearerToken(request: Request): Promise<Response | null> {
  const authHeader = request.headers.get('authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    return jsonResponse({ error: 'No autorizado: falta el token de sesión.' }, 401);
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    return jsonResponse({ error: 'No autorizado: token de sesión vacío.' }, 401);
  }

  const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const supabaseAnonKey = (
    process.env.SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    ''
  ).trim();

  if (!supabaseUrl || !supabaseAnonKey) {
    return jsonResponse(
      { error: 'Configuración de Supabase incompleta en el servidor.' },
      500,
    );
  }

  const serverSupabase = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data, error } = await serverSupabase.auth.getUser(token);
  if (error || !data.user) {
    return jsonResponse({ error: 'Sesión inválida o caducada. Inicia sesión de nuevo.' }, 401);
  }

  return null;
}

export async function handleVercelDocumentExtraction(
  request: Request,
  kind: 'ptu' | 'health-card',
): Promise<Response> {
  const authErrorResponse = await verifySupabaseBearerToken(request);
  if (authErrorResponse) {
    return authErrorResponse;
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return jsonResponse(
      { error: 'No se pudo leer el archivo enviado. Asegúrate de subir un PDF o imagen.' },
      400,
    );
  }

  const uploaded = formData.get('file');
  if (!uploaded || typeof uploaded === 'string' || typeof uploaded.arrayBuffer !== 'function') {
    return jsonResponse(
      {
        error:
          kind === 'ptu'
            ? 'No se recibió ningún archivo PDF ni imagen del PTU.'
            : 'No se recibió ninguna foto o PDF de la tarjeta sanitaria.',
      },
      400,
    );
  }

  if (uploaded.size <= 0) {
    return jsonResponse({ error: 'El archivo seleccionado está vacío.' }, 400);
  }

  if (uploaded.size > MAX_UPLOAD_BYTES) {
    return jsonResponse(
      { error: 'El archivo es demasiado grande (máximo 10 MB).' },
      413,
    );
  }

  const buffer = Buffer.from(await uploaded.arrayBuffer());
  const fileName = 'name' in uploaded && typeof uploaded.name === 'string' ? uploaded.name : '';
  const mimeType = detectMimeTypeFromBuffer(buffer, fileName, uploaded.type || '');

  if (!mimeType || !ALLOWED_MIME_TYPES.has(mimeType)) {
    return jsonResponse(
      { error: 'Formato no compatible. Sube un archivo PDF o una imagen (JPG, PNG, WEBP, HEIC).' },
      400,
    );
  }

  try {
    const base64 = buffer.toString('base64');
    const extracted =
      kind === 'ptu'
        ? await extractPtuFromDocument(base64, mimeType)
        : await extractHealthCardFromDocument(base64, mimeType);
    return jsonResponse(extracted, 200);
  } catch (err) {
    console.error(`[Vercel API] Error extracting ${kind}:`, err instanceof Error ? err.message : err);
    const message =
      err instanceof Error &&
      (err.message.includes('Gemini API') || err.message.includes('análisis óptico'))
        ? err.message
        : kind === 'ptu'
          ? 'No se pudo leer el documento PTU. Comprueba que la imagen o PDF sea legible.'
          : 'No se pudieron extraer los datos de la tarjeta sanitaria. Prueba con una foto más nítida.';
    return jsonResponse({ error: message }, 500);
  }
}

import { createClient } from '@supabase/supabase-js';
import { GoogleGenAI, ThinkingLevel, Type, type Schema } from '@google/genai';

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

const DEFAULT_MODELS = ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'] as const;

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
  const pdfProbe = buffer.subarray(0, Math.min(buffer.length, 1024));
  if (pdfProbe.includes(Buffer.from('%PDF-'))) {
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

  const normalizedDeclared = declaredType.trim().toLowerCase();
  const normalizedName = fileName.trim().toLowerCase();
  if (normalizedDeclared === 'image/jpg') return 'image/jpeg';
  if (ALLOWED_MIME_TYPES.has(normalizedDeclared)) return normalizedDeclared;
  if (normalizedName.endsWith('.pdf')) return 'application/pdf';
  if (normalizedName.endsWith('.jpg') || normalizedName.endsWith('.jpeg')) return 'image/jpeg';
  if (normalizedName.endsWith('.png')) return 'image/png';
  if (normalizedName.endsWith('.webp')) return 'image/webp';
  if (normalizedName.endsWith('.heic')) return 'image/heic';
  if (normalizedName.endsWith('.heif')) return 'image/heif';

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

function cleanJsonString(rawText: string): string {
  let cleaned = rawText.trim();
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  }
  return cleaned || '{}';
}

function isTransientGeminiError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const status = (err as { status?: number })?.status;
  if (status === 503 || status === 429 || status === 500 || status === 502 || status === 504) {
    return true;
  }
  return /503|429|500|502|504|UNAVAILABLE|RESOURCE_EXHAUSTED|overloaded|temporarily|fetch failed|ETIMEDOUT|ECONNRESET|timeout/i.test(
    msg,
  );
}

function formatGeminiErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  const status = (err as { status?: number })?.status;

  if (/GEMINI_API_KEY|clave de Gemini/i.test(raw)) {
    return 'La variable GEMINI_API_KEY no está configurada en Vercel (Settings → Environment Variables).';
  }
  if (/API_KEY_INVALID|API key not valid|invalid api key/i.test(raw)) {
    return 'La clave GEMINI_API_KEY configurada en Vercel no es válida. Revísala en Google AI Studio.';
  }
  if (status === 403 || /PERMISSION_DENIED/i.test(raw)) {
    return 'La clave GEMINI_API_KEY no tiene permiso para usar la API de Gemini (403).';
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(raw)) {
    return 'Se ha alcanzado el límite de cuota de Gemini API. Espera un momento y vuelve a intentarlo.';
  }
  if (status === 404 || /NOT_FOUND|is not found/i.test(raw)) {
    return 'El modelo de lectura de Gemini no está disponible para esta clave API (404).';
  }
  return 'El servicio de lectura de documentos no pudo responder en este momento. Espera unos segundos y vuelve a intentarlo.';
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timeout waiting for model response after ${timeoutMs}ms`));
    }, timeoutMs);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

async function callGeminiJson<T>(params: {
  base64Data: string;
  mimeType: string;
  prompt: string;
  systemInstruction: string;
  responseSchema: Schema;
}): Promise<T> {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('La clave de Gemini API no está configurada en el servidor.');
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const envModel = (process.env.GEMINI_MODEL || '').trim();
  const modelsToTry = envModel
    ? [envModel, ...DEFAULT_MODELS.filter((m) => m !== envModel)]
    : [...DEFAULT_MODELS];

  let lastError: unknown;
  let lastParsed: T | null = null;
  let hadValidResponse = false;

  for (let round = 1; round <= 2; round++) {
    for (const modelName of modelsToTry) {
      const useSchema = round === 1;
      try {
        const response = await withTimeout(
          ai.models.generateContent({
            model: modelName,
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: params.mimeType,
                    data: params.base64Data,
                  },
                },
                { text: params.prompt },
              ],
            },
            config: {
              systemInstruction: params.systemInstruction,
              responseMimeType: 'application/json',
              ...(useSchema ? { responseSchema: params.responseSchema } : {}),
              ...(modelName === 'gemini-4-hydrogen'
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                : {}),
            },
          }),
          26_000,
        );

        const text = cleanJsonString(response.text ?? '{}');
        const parsed = JSON.parse(text) as T;
        lastParsed = parsed;
        hadValidResponse = true;
        const asCard = parsed as Partial<ExtractedHealthCardResult>;
        if (String(asCard?.cipCode || '').trim() || String(asCard?.name || '').trim()) {
          return parsed;
        }
      } catch (err) {
        lastError = err;
        console.warn(
          `[Vercel Health Card OCR] Ronda ${round} con ${modelName} falló:`,
          err instanceof Error ? err.message : err,
        );
        if (isTransientGeminiError(err)) {
          await new Promise((r) => setTimeout(r, round * 500));
        }
      }
    }
  }

  if (hadValidResponse && lastParsed !== null) {
    return lastParsed;
  }

  throw lastError ?? new Error('No se pudo analizar la tarjeta sanitaria.');
}

interface ExtractedHealthCardResult {
  cipCode: string;
  name: string;
  birthDate: string;
  notes: string;
}

export async function POST(request: Request): Promise<Response> {
  const authErrorResponse = await verifySupabaseBearerToken(request);
  if (authErrorResponse) return authErrorResponse;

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
      { error: 'No se recibió ninguna foto o PDF de la tarjeta sanitaria.' },
      400,
    );
  }

  if (uploaded.size <= 0) {
    return jsonResponse({ error: 'El archivo seleccionado está vacío.' }, 400);
  }

  if (uploaded.size > MAX_UPLOAD_BYTES) {
    return jsonResponse({ error: 'El archivo es demasiado grande (máximo 10 MB).' }, 413);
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

  const prompt = `Analiza esta fotografía o documento PDF de una Tarjeta Sanitaria Individual (TSI / CIP / CIPA / SIP / TIS / SNS) o documento clínico español.
Extrae automáticamente los datos del paciente para generar el código de barras de la tarjeta sanitaria sin almacenar la imagen.

Reglas de extracción:
1. "cipCode": El número o código principal de identificación de la tarjeta sanitaria que se escanea en el código de barras de la farmacia (CIP, CIPA, SIP, TSI, TIS o Código de Identificación Personal).
   - Suele ser un código alfanumérico o numérico impreso encima o debajo del código de barras o en el frontal de la tarjeta (ej. "BBBB1234567890", "GARC1234567890", "AN1234567890", "1234567890").
   - Si hay varios códigos, prioriza el código asociado al código de barras (CIP / CIPA / SIP / TSI / TIS); si solo aparece el código SNS (16 caracteres que suele empezar por BBBB), usa ese.
   - Devuélvelo en MAYÚSCULAS y SIN espacios ni guiones.
2. "name": Nombre completo del titular de la tarjeta sanitaria (formateado de forma limpia, ej. "Carmen García López", en orden Nombre Apellidos si en la tarjeta viene Apellidos, Nombre).
3. "birthDate": Fecha de nacimiento del titular en formato YYYY-MM-DD si aparece impresa en la tarjeta o documento; si no aparece explícitamente, devuelve "".
4. "notes": Datos complementarios útiles impresos en la tarjeta o PDF en una sola línea breve (ej. Servicio de salud autonómico como SERMAS / CatSalut / SAS / Osakidetza / Sergas / Sacyl / GVA, Código SNS adicional, Centro de Salud o Médico asignado).`;

  try {
    const parsed = await callGeminiJson<Partial<ExtractedHealthCardResult>>({
      base64Data: buffer.toString('base64'),
      mimeType,
      prompt,
      systemInstruction:
        'Eres un experto en lectura óptica (OCR) e interpretación de Tarjetas Sanitarias Individuales (TSI/CIP/SIP/SNS) y documentos sanitarios de todas las Comunidades Autónomas de España. Devuelve únicamente JSON válido conforme al esquema.',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          cipCode: {
            type: Type.STRING,
            description:
              'Código CIP / CIPA / SIP / TSI o número de tarjeta sanitaria sin espacios para el código de barras.',
          },
          name: {
            type: Type.STRING,
            description: 'Nombre y apellidos del paciente titular de la tarjeta.',
          },
          birthDate: {
            type: Type.STRING,
            description: 'Fecha de nacimiento en formato YYYY-MM-DD si figura, o cadena vacía.',
          },
          notes: {
            type: Type.STRING,
            description:
              'Notas breves adicionales (Servicio de salud, código SNS, centro o médico).',
          },
        },
        required: ['cipCode', 'name', 'birthDate', 'notes'],
      },
    });

    const cleanCip = String(parsed.cipCode || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');

    const rawBirth = String(parsed.birthDate || '').trim();
    const validBirth = /^\d{4}-\d{2}-\d{2}$/.test(rawBirth) ? rawBirth : '';

    return jsonResponse(
      {
        cipCode: cleanCip,
        name: String(parsed.name || '').trim(),
        birthDate: validBirth,
        notes: String(parsed.notes || '').trim(),
      },
      200,
    );
  } catch (err) {
    console.error(
      '[Vercel API] Error extracting health card:',
      err instanceof Error ? err.message : err,
    );
    return jsonResponse({ error: formatGeminiErrorMessage(err) }, 500);
  }
}

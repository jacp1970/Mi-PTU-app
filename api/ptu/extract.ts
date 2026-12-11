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

const DEFAULT_MODELS = ['gemini-3.5-flash-lite', 'gemini-4-hydrogen'] as const;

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
    const normalizedDeclared = declaredType.trim().toLowerCase();
    const normalizedName = fileName.trim().toLowerCase();
    if (
      normalizedDeclared === 'image/heic' ||
      normalizedDeclared === 'image/heif' ||
      normalizedName.endsWith('.heic') ||
      normalizedName.endsWith('.heif')
    ) {
      return normalizedDeclared === 'image/heif' || normalizedName.endsWith('.heif')
        ? 'image/heif'
        : 'image/heic';
    }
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

  for (const modelName of modelsToTry) {
    for (let attempt = 1; attempt <= 2; attempt++) {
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
              responseSchema: params.responseSchema,
              ...(modelName === 'gemini-4-hydrogen'
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                : {}),
            },
          }),
          25_000,
        );

        const text = cleanJsonString(response.text ?? '{}');
        return JSON.parse(text) as T;
      } catch (err) {
        lastError = err;
        console.warn(
          `[Vercel PTU OCR] Intento ${attempt} con ${modelName} falló:`,
          err instanceof Error ? err.message : err,
        );
        if (isTransientGeminiError(err)) {
          await new Promise((r) => setTimeout(r, attempt * 500));
          continue;
        }
        break;
      }
    }
  }

  throw lastError ?? new Error('No se pudo analizar el documento.');
}

interface ExtractedPtuMedication {
  name: string;
  cnCode: string;
  activeIngredient: string;
  dosePerUnit: string;
  indication: string;
  discountMode: 'auto' | 'manual';
  scheduleTimes: Array<{ time: string; dose: number }>;
  unitsPerBox: number;
  minStock: number;
}

interface ExtractedPtuResult {
  patientNameHint: string;
  cipHint: string;
  medications: ExtractedPtuMedication[];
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
    return jsonResponse({ error: 'No se recibió ningún archivo PDF ni imagen del PTU.' }, 400);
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

  const prompt = `Analiza este documento PDF o fotografía de un Plan de Tratamiento Único (PTU), hoja de medicación activa, informe de alta o receta electrónica española (Osakidetza, SERMAS, CatSalut, SAS, Sergas, GVA, Sacyl, Osasunbidea, etc.).
Extrae TODOS los medicamentos, tratamientos activos o fármacos que aparezcan en el documento en formato JSON estructurado.

Reglas de extracción:
1. "name": Nombre comercial o nombre del medicamento/principio activo con su dosis tal como aparece (ej. "Sintrom 4 mg", "Enalapril Cinfa 20 mg", "Omeprazol 20 mg", "Paracetamol 1g").
2. "cnCode": Código Nacional español de 6 dígitos si aparece visible, si no cadena vacía "".
3. "activeIngredient": Principio(s) activo(s) (ej. "Omeprazol", "Metformina hidrocloruro"). Si solo figura un nombre genérico, úsalo también aquí.
4. "dosePerUnit": Dosis por comprimido/unidad/sobre/pulsación (ej. "20 mg", "500 mg", "100 UI/ml").
5. "indication": Breve explicación clara en español (máximo 12 palabras) de para qué sirve habitualmente ese fármaco o la indicación que conste en el documento (ej. "Protector gástrico", "Control de la tensión arterial").
6. "scheduleTimes": Lista de tomas diarias en formato HH:MM (24h) y cantidad de unidades por toma ("dose", número decimal como 1, 0.5, 2).
   - Si aparece pauta tipo "1-0-1" o "Desayuno y Cena" -> [{"time": "09:00", "dose": 1}, {"time": "21:00", "dose": 1}].
   - Si aparece "1-1-1" -> [{"time": "09:00", "dose": 1}, {"time": "14:00", "dose": 1}, {"time": "21:00", "dose": 1}].
   - Si aparece "0-0-1" o "Noche" / "Cena" -> [{"time": "21:00", "dose": 1}].
   - Si aparece "1-0-0" o "Cada 24 horas" / "1 al día" / "Mañana" / "Desayuno" -> [{"time": "09:00", "dose": 1}].
   - Si aparece "cada 8 horas" -> [{"time": "08:00", "dose": 1}, {"time": "16:00", "dose": 1}, {"time": "00:00", "dose": 1}].
   - Si aparece "cada 12 horas" -> [{"time": "09:00", "dose": 1}, {"time": "21:00", "dose": 1}].
   - Si es "si precisa" / a demanda / rescate, deja scheduleTimes vacío [] y pon discountMode = "manual".
7. "discountMode": Usa "auto" para tratamientos con pauta diaria fija, y "manual" para medicamentos a demanda ("si dolor", "si fiebre", inhaladores de rescate, pomadas, gotas o pautas irregulares).
8. "unitsPerBox": Número habitual de unidades por envase en España (ej. 28, 30, 56, 60; si no se especifica, usa 30).
9. "minStock": Stock mínimo recomendado en unidades (aprox. 7 días de tratamiento o mínimo 7).
10. Si aparece el nombre del paciente o el código CIP/TSI/TIS en cualquier parte del documento, inclúyelos en "patientNameHint" y "cipHint" (o "" si no aparecen).`;

  try {
    const parsed = await callGeminiJson<Partial<ExtractedPtuResult> | ExtractedPtuMedication[]>({
      base64Data: buffer.toString('base64'),
      mimeType,
      prompt,
      systemInstruction:
        'Eres un farmacéutico clínico experto en interpretar hojas de Plan de Tratamiento Único (PTU), hojas de medicación activa y recetas electrónicas del Sistema Nacional de Salud de España. Extrae siempre todos los medicamentos visibles en el documento y devuelve únicamente JSON válido conforme al esquema.',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          patientNameHint: {
            type: Type.STRING,
            description: 'Nombre del paciente si figura en el documento, si no vacío.',
          },
          cipHint: {
            type: Type.STRING,
            description: 'Código CIP, TIS o TSI de la tarjeta sanitaria si figura, si no vacío.',
          },
          medications: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                name: { type: Type.STRING },
                cnCode: { type: Type.STRING },
                activeIngredient: { type: Type.STRING },
                dosePerUnit: { type: Type.STRING },
                indication: { type: Type.STRING },
                discountMode: { type: Type.STRING },
                scheduleTimes: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      time: { type: Type.STRING },
                      dose: { type: Type.NUMBER },
                    },
                    required: ['time', 'dose'],
                  },
                },
                unitsPerBox: { type: Type.NUMBER },
                minStock: { type: Type.NUMBER },
              },
              required: [
                'name',
                'cnCode',
                'activeIngredient',
                'dosePerUnit',
                'indication',
                'discountMode',
                'scheduleTimes',
                'unitsPerBox',
                'minStock',
              ],
            },
          },
        },
        required: ['patientNameHint', 'cipHint', 'medications'],
      },
    });

    const rawMedsList = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.medications)
        ? parsed.medications
        : [];

    const medications = rawMedsList
      .map((m) => ({
        name: String(m.name || m.activeIngredient || '').trim(),
        cnCode: String(m.cnCode || '').replace(/\D/g, '').slice(0, 6),
        activeIngredient: String(m.activeIngredient || '').trim(),
        dosePerUnit: String(m.dosePerUnit || '').trim(),
        indication: String(m.indication || '').trim(),
        discountMode: (m.discountMode === 'manual' ? 'manual' : 'auto') as 'auto' | 'manual',
        scheduleTimes: Array.isArray(m.scheduleTimes)
          ? m.scheduleTimes
              .filter((s) => s && typeof s.time === 'string')
              .map((s) => ({
                time: s.time.trim(),
                dose: Number(s.dose) > 0 ? Number(s.dose) : 1,
              }))
          : [{ time: '09:00', dose: 1 }],
        unitsPerBox: Number(m.unitsPerBox) > 0 ? Number(m.unitsPerBox) : 30,
        minStock: Number(m.minStock) > 0 ? Number(m.minStock) : 10,
      }))
      .filter((m) => m.name.length > 0);

    const objParsed = Array.isArray(parsed) ? {} : parsed;

    return jsonResponse(
      {
        patientNameHint: String(objParsed?.patientNameHint || '').trim(),
        cipHint: String(objParsed?.cipHint || '')
          .toUpperCase()
          .replace(/[^A-Z0-9]/g, ''),
        medications,
      },
      200,
    );
  } catch (err) {
    console.error('[Vercel API] Error extracting PTU:', err instanceof Error ? err.message : err);
    return jsonResponse({ error: formatGeminiErrorMessage(err) }, 500);
  }
}

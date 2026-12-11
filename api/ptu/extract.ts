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

// Prefer gemini-4-hydrogen (ThinkingLevel.LOW) first for high-accuracy Spanish clinical OCR & tables,
// with gemini-3.5-flash-lite as fast fallback.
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
  // PDF spec allows %PDF- anywhere within the first 1024 bytes (e.g. BOM or portal prefix)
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
  if (!cleaned) return '{}';
  if (cleaned.startsWith('{') || cleaned.startsWith('[')) {
    return cleaned;
  }
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return cleaned.slice(firstBrace, lastBrace + 1);
  }
  const firstBracket = cleaned.indexOf('[');
  const lastBracket = cleaned.lastIndexOf(']');
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    return cleaned.slice(firstBracket, lastBracket + 1);
  }
  return cleaned;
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
  if (status === 400 || /INVALID_ARGUMENT|password|encrypted|corrupt/i.test(raw)) {
    return 'No se pudo procesar el archivo. Si el PDF está protegido o dañado, haz una captura o foto de la hoja y súbela como imagen.';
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

async function callSingleGeminiJson<T>(
  ai: GoogleGenAI,
  modelName: string,
  params: {
    base64Data: string;
    mimeType: string;
    prompt: string;
    systemInstruction: string;
    responseSchema?: Schema;
  },
  timeoutMs: number,
): Promise<T> {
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
        ...(params.responseSchema ? { responseSchema: params.responseSchema } : {}),
        ...(modelName === 'gemini-4-hydrogen'
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : {}),
      },
    }),
    timeoutMs,
  );

  const text = cleanJsonString(response.text ?? '{}');
  return JSON.parse(text) as T;
}

async function callGeminiJson<T>(params: {
  base64Data: string;
  mimeType: string;
  prompt: string;
  systemInstruction: string;
  responseSchema: Schema;
  isResultUseful?: (parsed: T) => boolean;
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

  // Interleave across models (Round 1 with responseSchema, Round 2 without responseSchema / retry transient errors)
  for (let round = 1; round <= 2; round++) {
    for (const modelName of modelsToTry) {
      const useSchema = round === 1;
      try {
        const parsed = await callSingleGeminiJson<T>(
          ai,
          modelName,
          {
            base64Data: params.base64Data,
            mimeType: params.mimeType,
            prompt: params.prompt,
            systemInstruction: params.systemInstruction,
            responseSchema: useSchema ? params.responseSchema : undefined,
          },
          26_000,
        );

        lastParsed = parsed;
        hadValidResponse = true;

        if (!params.isResultUseful || params.isResultUseful(parsed)) {
          return parsed;
        }

        console.warn(
          `[Vercel PTU OCR] Ronda ${round} con ${modelName} devolvió 0 medicamentos; probando alternativa...`,
        );
      } catch (err) {
        lastError = err;
        console.warn(
          `[Vercel PTU OCR] Ronda ${round} con ${modelName} falló:`,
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
  next_pickup_date: string | null;
}

const SPANISH_MONTHS: Record<string, string> = {
  ene: '01',
  enero: '01',
  feb: '02',
  febrero: '02',
  mar: '03',
  marzo: '03',
  abr: '04',
  abril: '04',
  may: '05',
  mayo: '05',
  jun: '06',
  junio: '06',
  jul: '07',
  julio: '07',
  ago: '08',
  agosto: '08',
  sep: '09',
  sept: '09',
  septiembre: '09',
  oct: '10',
  octubre: '10',
  nov: '11',
  noviembre: '11',
  dic: '12',
  diciembre: '12',
};

function normalizeOptionalDate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /^(null|none|n\/a|sin fecha|-+)$/i.test(trimmed)) return null;

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;

  const isoPrefix = /^(\d{4}-\d{2}-\d{2})T/.exec(trimmed);
  if (isoPrefix) return isoPrefix[1];

  const esMatch = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/.exec(trimmed);
  if (esMatch) {
    const day = Number(esMatch[1]);
    const month = Number(esMatch[2]);
    const yearNum = esMatch[3].length === 2 ? 2000 + Number(esMatch[3]) : Number(esMatch[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && yearNum >= 2000 && yearNum <= 2100) {
      return `${String(yearNum).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  const textMonthMatch = /^(\d{1,2})\s+(?:de\s+)?([a-záéíóúñ]+)\.?\s+(?:de\s+)?(\d{4})$/i.exec(
    trimmed,
  );
  if (textMonthMatch) {
    const day = Number(textMonthMatch[1]);
    const monthKey = textMonthMatch[2].toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const mm = SPANISH_MONTHS[monthKey];
    const yyyy = textMonthMatch[3];
    if (mm && day >= 1 && day <= 31) {
      return `${yyyy}-${mm}-${String(day).padStart(2, '0')}`;
    }
  }

  return null;
}

function normalizeScheduleTimeString(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const hmMatch = /^(\d{1,2})[:.hH](\d{2})/.exec(trimmed);
  if (hmMatch) {
    const h = Number(hmMatch[1]);
    const m = Number(hmMatch[2]);
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    }
  }

  const lower = trimmed
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (/desayun|manan|ayun/.test(lower)) return '09:00';
  if (/comid|almuerz|mediod/.test(lower)) return '14:00';
  if (/meriend|tard/.test(lower)) return '18:00';
  if (/cen|noch|acost|dorm/.test(lower)) return '21:00';

  return null;
}

function extractRawMedicationArray(parsed: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(parsed)) {
    return parsed.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
  }
  if (!parsed || typeof parsed !== 'object') return [];
  const obj = parsed as Record<string, unknown>;
  const candidates = [
    obj.medications,
    obj.medicamentos,
    obj.tratamientos,
    obj.treatments,
    obj.items,
    obj.drugs,
  ];
  for (const list of candidates) {
    if (Array.isArray(list)) {
      return list.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
    }
  }
  return [];
}

function normalizeExtractedMedications(parsed: unknown): ExtractedPtuMedication[] {
  const rawMedsList = extractRawMedicationArray(parsed);

  return rawMedsList
    .map((m) => {
      const name = String(
        m.name ?? m.nombre ?? m.medicamento ?? m.activeIngredient ?? m.principio_activo ?? '',
      ).trim();
      const cnCode = String(m.cnCode ?? m.cn_code ?? m.cn ?? '')
        .replace(/\D/g, '')
        .slice(0, 6);
      const activeIngredient = String(
        m.activeIngredient ?? m.active_ingredient ?? m.principio_activo ?? '',
      ).trim();
      const dosePerUnit = String(m.dosePerUnit ?? m.dose_per_unit ?? m.dosis ?? '').trim();
      const indication = String(m.indication ?? m.indicacion ?? '').trim();
      const rawMode = String(m.discountMode ?? m.discount_mode ?? 'auto')
        .trim()
        .toLowerCase();
      const discountMode: 'auto' | 'manual' = rawMode === 'manual' ? 'manual' : 'auto';

      const rawSchedule = m.scheduleTimes ?? m.schedule_times ?? m.tomas;
      const scheduleTimes = Array.isArray(rawSchedule)
        ? rawSchedule
            .map((s) => {
              if (!s || typeof s !== 'object') return null;
              const slot = s as Record<string, unknown>;
              const normalizedTime = normalizeScheduleTimeString(slot.time ?? slot.hora);
              if (!normalizedTime) return null;
              const doseNum = Number(slot.dose ?? slot.dosis ?? slot.cantidad);
              return {
                time: normalizedTime,
                dose: Number.isFinite(doseNum) && doseNum > 0 ? doseNum : 1,
              };
            })
            .filter((s): s is { time: string; dose: number } => s !== null)
        : discountMode === 'manual'
          ? []
          : [{ time: '09:00', dose: 1 }];

      const unitsPerBoxNum = Number(m.unitsPerBox ?? m.units_per_box ?? m.unidades_caja);
      const minStockNum = Number(m.minStock ?? m.min_stock);

      return {
        name,
        cnCode,
        activeIngredient,
        dosePerUnit,
        indication,
        discountMode,
        scheduleTimes,
        unitsPerBox: Number.isFinite(unitsPerBoxNum) && unitsPerBoxNum > 0 ? unitsPerBoxNum : 30,
        minStock: Number.isFinite(minStockNum) && minStockNum > 0 ? minStockNum : 10,
        next_pickup_date: normalizeOptionalDate(
          m.next_pickup_date ?? m.nextPickupDate ?? m.fecha_dispensacion ?? m.proxima_dispensacion,
        ),
      };
    })
    .filter((m) => m.name.length > 0);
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

  const prompt = `Analiza cuidadosamente TODAS las páginas, tablas y columnas de este documento PDF o fotografía de un Plan de Tratamiento Único (PTU), hoja de medicación activa, informe de alta o receta electrónica española (Osakidetza, SERMAS, CatSalut, SAS, Sergas, GVA, Sacyl, Osasunbidea, SCS, SESCAM, etc.).
Extrae TODOS los medicamentos, tratamientos activos, crónicos o a demanda que aparezcan en el documento en un objeto JSON con la estructura:
{"patientNameHint": "", "cipHint": "", "medications": [{ "name": "", "cnCode": "", "activeIngredient": "", "dosePerUnit": "", "indication": "", "discountMode": "auto", "scheduleTimes": [{"time": "09:00", "dose": 1}], "unitsPerBox": 30, "minStock": 10, "next_pickup_date": null }]}

Reglas de extracción:
1. "name": Nombre comercial o nombre del medicamento/principio activo con su dosis tal como aparece (ej. "Sintrom 4 mg", "Enalapril Cinfa 20 mg", "Omeprazol 20 mg", "Paracetamol 1g"). No omitas ningún fármaco visible.
2. "cnCode": Código Nacional español de 6 dígitos si aparece visible, si no cadena vacía "".
3. "activeIngredient": Principio(s) activo(s) (ej. "Omeprazol", "Metformina hidrocloruro"). Si solo figura un nombre genérico, úsalo también aquí.
4. "dosePerUnit": Dosis por comprimido/unidad/sobre/pulsación (ej. "20 mg", "500 mg", "100 UI/ml").
5. "indication": Breve explicación clara en español (máximo 12 palabras) de para qué sirve habitualmente ese fármaco o la indicación que conste en el documento (ej. "Protector gástrico", "Control de la tensión arterial").
6. "scheduleTimes": Lista de tomas diarias en formato HH:MM (24h, ej. "09:00", "14:00", "21:00") y cantidad de unidades por toma ("dose", número decimal como 1, 0.5, 2).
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
10. Si aparece el nombre del paciente o el código CIP/TSI/TIS en cualquier parte del documento, inclúyelos en "patientNameHint" y "cipHint" (o "" si no aparecen).
11. "next_pickup_date": Busca en la hoja la fecha oficial de próxima dispensación o disponibilidad en farmacia de cada medicamento (por ejemplo "Próxima dispensación", "Disponible desde", "Fecha recogida", "Próxima retirada" o columnas de fechas de dispensación del plan terapéutico). Si aparece impresa explícitamente para ese fármaco, devuélvela en formato YYYY-MM-DD. Si no aparece ninguna fecha para ese medicamento, devuelve estrictamente null (NUNCA inventes, estimes ni calcules una fecha).`;

  try {
    const parsed = await callGeminiJson<unknown>({
      base64Data: buffer.toString('base64'),
      mimeType,
      prompt,
      systemInstruction:
        'Eres un farmacéutico clínico experto en interpretar hojas de Plan de Tratamiento Único (PTU), hojas de medicación activa y recetas electrónicas del Sistema Nacional de Salud de España. Extrae siempre todos los medicamentos visibles en todas las páginas del documento y devuelve únicamente JSON válido.',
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
                next_pickup_date: {
                  type: Type.STRING,
                  nullable: true,
                  description:
                    'Fecha oficial de próxima dispensación o disponibilidad en farmacia en formato YYYY-MM-DD si aparece impresa en la hoja para este medicamento, o null si no consta. Nunca inventar ni calcular.',
                },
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
      isResultUseful: (candidate) => normalizeExtractedMedications(candidate).length > 0,
    });

    const medications = normalizeExtractedMedications(parsed);
    const objParsed =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};

    return jsonResponse(
      {
        patientNameHint: String(objParsed.patientNameHint ?? objParsed.paciente ?? '').trim(),
        cipHint: String(objParsed.cipHint ?? objParsed.cip ?? '')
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

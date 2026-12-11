import { GoogleGenAI, ThinkingLevel, Type, type Schema } from '@google/genai';

// Prefer gemini-4-hydrogen (ThinkingLevel.LOW) first for high-accuracy Spanish clinical OCR & tables,
// with gemini-3.5-flash-lite as fast fallback.
const FALLBACK_MODELS = ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'] as const;

function getAiClient(): GoogleGenAI {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('La clave de Gemini API no está configurada en el servidor.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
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

function formatGeminiErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  const status = (err as { status?: number })?.status;

  if (/GEMINI_API_KEY|clave de Gemini/i.test(raw)) {
    return 'La clave de Gemini API no está configurada en el servidor.';
  }
  if (/API_KEY_INVALID|API key not valid|invalid api key/i.test(raw)) {
    return 'La clave GEMINI_API_KEY no es válida. Revísala en la configuración.';
  }
  if (status === 403 || /PERMISSION_DENIED/i.test(raw)) {
    return 'La clave GEMINI_API_KEY no tiene permiso para usar la API de Gemini (403).';
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(raw)) {
    return 'Se ha alcanzado el límite temporal de cuota de Gemini API. Espera un momento y vuelve a intentarlo.';
  }
  if (status === 404 || /NOT_FOUND|is not found/i.test(raw)) {
    return 'El modelo de lectura de Gemini no está disponible para esta clave API (404).';
  }
  if (status === 400 || /INVALID_ARGUMENT|password|encrypted|corrupt/i.test(raw)) {
    return 'No se pudo procesar el archivo. Si el PDF está protegido o dañado, haz una captura o foto de la hoja y súbela como imagen.';
  }
  return 'El servicio de análisis óptico está muy solicitado en este momento. Espera unos segundos y vuelve a intentarlo.';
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

async function generateJsonWithFallback<T>(params: {
  base64Data: string;
  mimeType: string;
  prompt: string;
  systemInstruction: string;
  responseSchema: Schema;
  isResultUseful?: (parsed: T) => boolean;
}): Promise<T> {
  const ai = getAiClient();
  const envModel = (process.env.GEMINI_MODEL || '').trim();
  const modelsToTry = envModel
    ? [envModel, ...FALLBACK_MODELS.filter((m) => m !== envModel)]
    : [...FALLBACK_MODELS];

  let lastError: unknown;
  let lastParsed: T | null = null;
  let hadValidResponse = false;

  // Interleave across models (Round 1: all models with schema; Round 2: retry on transient errors or empty extraction)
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
          30_000,
        );

        lastParsed = parsed;
        hadValidResponse = true;

        if (!params.isResultUseful || params.isResultUseful(parsed)) {
          return parsed;
        }

        console.warn(
          `[Gemini] Ronda ${round} con ${modelName} devolvió resultado vacío; probando alternativa...`,
        );
      } catch (err) {
        lastError = err;
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[Gemini] Ronda ${round} con modelo ${modelName} falló:`, msg);
        if (isTransientGeminiError(err)) {
          await new Promise((r) => setTimeout(r, round * 600));
        }
      }
    }
  }

  if (hadValidResponse && lastParsed !== null) {
    return lastParsed;
  }

  console.error('[Gemini] Todos los modelos de extracción fallaron:', lastError);
  throw new Error(formatGeminiErrorMessage(lastError));
}

export interface ExtractedPtuMedication {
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

export interface ExtractedPtuResult {
  patientNameHint: string;
  cipHint: string;
  medications: ExtractedPtuMedication[];
}

export async function extractPtuFromDocument(
  base64Data: string,
  mimeType: string,
): Promise<ExtractedPtuResult> {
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

  const parsed = await generateJsonWithFallback<unknown>({
    base64Data,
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

  const meds = normalizeExtractedMedications(parsed);
  const objParsed =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};

  return {
    patientNameHint: String(objParsed.patientNameHint ?? objParsed.paciente ?? '').trim(),
    cipHint: String(objParsed.cipHint ?? objParsed.cip ?? '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, ''),
    medications: meds,
  };
}

export interface ExtractedHealthCardResult {
  cipCode: string;
  name: string;
  birthDate: string;
  notes: string;
}

export async function extractHealthCardFromDocument(
  base64Data: string,
  mimeType: string,
): Promise<ExtractedHealthCardResult> {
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

  const parsed = await generateJsonWithFallback<Partial<ExtractedHealthCardResult>>({
    base64Data,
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
    isResultUseful: (candidate) =>
      Boolean(
        String(candidate?.cipCode || '').trim() ||
          String(candidate?.name || '').trim(),
      ),
  });

  const cleanCip = String(parsed.cipCode || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');

  const validBirth = normalizeOptionalDate(parsed.birthDate) || '';

  return {
    cipCode: cleanCip,
    name: String(parsed.name || '').trim(),
    birthDate: validBirth,
    notes: String(parsed.notes || '').trim(),
  };
}

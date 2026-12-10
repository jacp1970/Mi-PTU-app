import { GoogleGenAI, ThinkingLevel, Type, type Schema } from '@google/genai';

// gemini-3.5-flash-lite uses minimal thinking by default (~1.2s latency for OCR/JSON).
// gemini-4-hydrogen is used with ThinkingLevel.LOW as high-reliability fallback.
const FALLBACK_MODELS = ['gemini-3.5-flash-lite', 'gemini-4-hydrogen'] as const;

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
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
  return cleaned || '{}';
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

async function generateJsonWithFallback<T>(params: {
  base64Data: string;
  mimeType: string;
  prompt: string;
  systemInstruction: string;
  responseSchema: Schema;
}): Promise<T> {
  const ai = getAiClient();
  let lastError: unknown;

  for (const modelName of FALLBACK_MODELS) {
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
          `[Gemini] Intento ${attempt} con modelo ${modelName} falló:`,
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

  console.error('[Gemini] Todos los modelos de extracción fallaron:', lastError);
  throw new Error(
    'El servicio de análisis óptico está muy solicitado en este momento. Espera unos segundos y vuelve a intentarlo.',
  );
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

  const parsed = await generateJsonWithFallback<
    Partial<ExtractedPtuResult> | ExtractedPtuMedication[]
  >({
    base64Data,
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

  const meds = rawMedsList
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

  return {
    patientNameHint: String(objParsed?.patientNameHint || '').trim(),
    cipHint: String(objParsed?.cipHint || '')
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
  });

  const cleanCip = String(parsed.cipCode || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');

  const rawBirth = String(parsed.birthDate || '').trim();
  const validBirth = /^\d{4}-\d{2}-\d{2}$/.test(rawBirth) ? rawBirth : '';

  return {
    cipCode: cleanCip,
    name: String(parsed.name || '').trim(),
    birthDate: validBirth,
    notes: String(parsed.notes || '').trim(),
  };
}

export interface ParsedMedicationCode {
  raw: string;
  format: 'EAN-13' | 'GS1-DataMatrix' | 'CN' | 'UNKNOWN';
  cnCode: string | null;
  gtin: string | null;
  expiryDate: string | null; // YYYY-MM-DD
  batchCode: string | null;
  serialNumber: string | null;
}

function gs1DateToIso(yymmdd: string): string | null {
  if (!/^\d{6}$/.test(yymmdd)) return null;
  const yy = Number(yymmdd.slice(0, 2));
  const mm = Number(yymmdd.slice(2, 4));
  let dd = Number(yymmdd.slice(4, 6));
  if (mm < 1 || mm > 12) return null;
  const year = 2000 + yy;
  if (dd === 0) {
    // GS1 standard: day 00 means last day of that month
    dd = new Date(year, mm, 0).getDate();
  }
  const maxDay = new Date(year, mm, 0).getDate();
  if (dd < 1 || dd > maxDay) return null;
  return `${year}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

function extractCnFromEanOrGtin(code: string): string | null {
  const digits = code.replace(/\D/g, '');
  // Spanish pharmacy GTIN-14: 0847000XXXXXXC
  if (digits.length === 14 && digits.startsWith('0847000')) {
    return digits.slice(7, 13);
  }
  // Spanish pharmacy EAN-13: 847000XXXXXXC
  if (digits.length === 13 && digits.startsWith('847000')) {
    return digits.slice(6, 12);
  }
  // Direct 6 or 7 digit CN (7th digit is check digit)
  if (digits.length === 6) {
    return digits;
  }
  if (digits.length === 7) {
    return digits.slice(0, 6);
  }
  return null;
}

/**
 * Parses Spanish pharmacy EAN-13 barcodes, GS1 DataMatrix (FNC1 or parenthesized),
 * and direct 6-digit Código Nacional strings.
 */
export function parseMedicationBarcode(rawInput: string): ParsedMedicationCode {
  const raw = rawInput.trim();
  // Remove leading AIM symbology identifiers like ]d2, ]C1, ]E0
  const cleaned = raw.replace(/^\][a-zA-Z]\d/, '');

  // Case 1: Pure numeric EAN-13 or CN
  if (/^\d{6,7}$/.test(cleaned)) {
    return {
      raw,
      format: 'CN',
      cnCode: extractCnFromEanOrGtin(cleaned),
      gtin: null,
      expiryDate: null,
      batchCode: null,
      serialNumber: null,
    };
  }

  if (/^\d{13}$/.test(cleaned)) {
    return {
      raw,
      format: 'EAN-13',
      cnCode: extractCnFromEanOrGtin(cleaned),
      gtin: `0${cleaned}`,
      expiryDate: null,
      batchCode: null,
      serialNumber: null,
    };
  }

  // Case 2: Parenthesized GS1 format, e.g. (01)08470006543219(17)270531(10)AB1234(21)998877
  if (cleaned.includes('(') && cleaned.includes(')')) {
    let gtin: string | null = null;
    let expiryDate: string | null = null;
    let batchCode: string | null = null;
    let serialNumber: string | null = null;
    let cnCode: string | null = null;

    const regex = /\((\d{2,4})\)([^()]+)/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(cleaned)) !== null) {
      const ai = match[1];
      const val = match[2].trim();
      if (ai === '01') {
        gtin = val;
        cnCode = cnCode || extractCnFromEanOrGtin(val);
      } else if (ai === '17') {
        expiryDate = gs1DateToIso(val);
      } else if (ai === '10') {
        batchCode = val;
      } else if (ai === '21') {
        serialNumber = val;
      } else if (ai === '712') {
        cnCode = extractCnFromEanOrGtin(val) || cnCode;
      }
    }

    return {
      raw,
      format: 'GS1-DataMatrix',
      cnCode,
      gtin,
      expiryDate,
      batchCode,
      serialNumber,
    };
  }

  // Case 3: Raw GS1 DataMatrix with FNC1 (\x1d / GS char) or fixed-length AIs
  let gtin: string | null = null;
  let expiryDate: string | null = null;
  let batchCode: string | null = null;
  let serialNumber: string | null = null;
  let cnCode: string | null = null;

  const GS = '\u001d';
  let idx = 0;
  let matchedAnyGs1 = false;

  while (idx < cleaned.length) {
    if (cleaned[idx] === GS) {
      idx += 1;
      continue;
    }

    const ai2 = cleaned.slice(idx, idx + 2);
    const ai3 = cleaned.slice(idx, idx + 3);

    if (ai2 === '01' && idx + 16 <= cleaned.length && /^\d{14}$/.test(cleaned.slice(idx + 2, idx + 16))) {
      gtin = cleaned.slice(idx + 2, idx + 16);
      cnCode = cnCode || extractCnFromEanOrGtin(gtin);
      idx += 16;
      matchedAnyGs1 = true;
    } else if (ai2 === '17' && idx + 8 <= cleaned.length && /^\d{6}$/.test(cleaned.slice(idx + 2, idx + 8))) {
      expiryDate = gs1DateToIso(cleaned.slice(idx + 2, idx + 8));
      idx += 8;
      matchedAnyGs1 = true;
    } else if (ai2 === '11' && idx + 8 <= cleaned.length && /^\d{6}$/.test(cleaned.slice(idx + 2, idx + 8))) {
      // Production date, skip
      idx += 8;
      matchedAnyGs1 = true;
    } else if (ai3 === '712') {
      const nextGs = cleaned.indexOf(GS, idx + 3);
      const val = nextGs === -1 ? cleaned.slice(idx + 3) : cleaned.slice(idx + 3, nextGs);
      cnCode = extractCnFromEanOrGtin(val) || cnCode;
      idx = nextGs === -1 ? cleaned.length : nextGs + 1;
      matchedAnyGs1 = true;
    } else if (ai2 === '10' || ai2 === '21') {
      const nextGs = cleaned.indexOf(GS, idx + 2);
      const val = nextGs === -1 ? cleaned.slice(idx + 2) : cleaned.slice(idx + 2, nextGs);
      if (ai2 === '10') batchCode = val;
      if (ai2 === '21') serialNumber = val;
      idx = nextGs === -1 ? cleaned.length : nextGs + 1;
      matchedAnyGs1 = true;
    } else {
      break;
    }
  }

  if (matchedAnyGs1) {
    return {
      raw,
      format: 'GS1-DataMatrix',
      cnCode,
      gtin,
      expiryDate,
      batchCode,
      serialNumber,
    };
  }

  // Fallback: look for Spanish pharmacy pattern 847000XXXXXX anywhere inside string
  const fallbackMatch = /847000(\d{6})/.exec(cleaned);
  return {
    raw,
    format: fallbackMatch ? 'EAN-13' : 'UNKNOWN',
    cnCode: fallbackMatch ? fallbackMatch[1] : null,
    gtin: null,
    expiryDate: null,
    batchCode: null,
    serialNumber: null,
  };
}

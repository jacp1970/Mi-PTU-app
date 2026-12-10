export interface ScheduleEntry {
  time: string; // "HH:MM"
  dose: number;
}

export interface MedicationBoxLike {
  id: string;
  medicationId: string;
  batchCode: string;
  expiryDate: string; // "YYYY-MM-DD"
  initialUnits: number;
  remainingUnits: number;
  createdAt?: string | Date;
}

export interface MedicationLike {
  discountMode: 'auto' | 'manual' | string;
  scheduleTimes: ScheduleEntry[];
  minStock: number;
  minStockType?: 'units' | 'days' | string;
  stockBase: number;
  referenceTimestamp: string | Date;
  unitsPerBox: number;
  boxes?: MedicationBoxLike[];
}

export function roundUnits(value: number): number {
  return Math.round(value * 100) / 100;
}

export function parseTimeToMinutes(timeStr: string): { hours: number; minutes: number } | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(timeStr.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return { hours, minutes };
}

/**
 * Counts how many times a daily HH:MM scheduled dose occurred strictly after `fromDate`
 * and up to `toDate` (inclusive), using local date components consistently.
 */
export function countOccurrencesInRange(
  timeStr: string,
  fromDate: Date,
  toDate: Date,
): number {
  if (toDate.getTime() <= fromDate.getTime()) return 0;
  const parsed = parseTimeToMinutes(timeStr);
  if (!parsed) return 0;

  const startDay = new Date(
    fromDate.getFullYear(),
    fromDate.getMonth(),
    fromDate.getDate(),
    parsed.hours,
    parsed.minutes,
    0,
    0,
  );

  let firstOccurrence = startDay;
  if (firstOccurrence.getTime() <= fromDate.getTime()) {
    firstOccurrence = new Date(
      startDay.getFullYear(),
      startDay.getMonth(),
      startDay.getDate() + 1,
      parsed.hours,
      parsed.minutes,
      0,
      0,
    );
  }

  if (firstOccurrence.getTime() > toDate.getTime()) return 0;

  const endDay = new Date(
    toDate.getFullYear(),
    toDate.getMonth(),
    toDate.getDate(),
    parsed.hours,
    parsed.minutes,
    0,
    0,
  );

  let lastOccurrence = endDay;
  if (lastOccurrence.getTime() > toDate.getTime()) {
    lastOccurrence = new Date(
      endDay.getFullYear(),
      endDay.getMonth(),
      endDay.getDate() - 1,
      parsed.hours,
      parsed.minutes,
      0,
      0,
    );
  }

  if (lastOccurrence.getTime() < firstOccurrence.getTime()) return 0;

  // Use UTC noon difference to stay immune to DST transitions
  const firstUtc = Date.UTC(
    firstOccurrence.getFullYear(),
    firstOccurrence.getMonth(),
    firstOccurrence.getDate(),
  );
  const lastUtc = Date.UTC(
    lastOccurrence.getFullYear(),
    lastOccurrence.getMonth(),
    lastOccurrence.getDate(),
  );
  const dayDiff = Math.round((lastUtc - firstUtc) / 86_400_000);
  return dayDiff + 1;
}

export function calculateElapsedScheduledUnits(
  scheduleTimes: ScheduleEntry[],
  referenceTimestamp: string | Date,
  now: Date = new Date(),
): number {
  if (!Array.isArray(scheduleTimes) || scheduleTimes.length === 0) return 0;
  const refDate =
    referenceTimestamp instanceof Date ? referenceTimestamp : new Date(referenceTimestamp);
  if (Number.isNaN(refDate.getTime())) return 0;

  let total = 0;
  for (const item of scheduleTimes) {
    const dose = Number(item.dose);
    if (!Number.isFinite(dose) || dose <= 0) continue;
    const count = countOccurrencesInRange(item.time, refDate, now);
    total += count * dose;
  }
  return roundUnits(total);
}

export function calculateDailyDose(scheduleTimes: ScheduleEntry[]): number {
  if (!Array.isArray(scheduleTimes)) return 0;
  return roundUnits(
    scheduleTimes.reduce((acc, item) => {
      const dose = Number(item.dose);
      return acc + (Number.isFinite(dose) && dose > 0 ? dose : 0);
    }, 0),
  );
}

export function getEffectiveMinUnits(med: MedicationLike): number {
  const minStock = Number(med.minStock) || 0;
  if (med.minStockType === 'days') {
    const daily = calculateDailyDose(med.scheduleTimes);
    return daily > 0 ? roundUnits(minStock * daily) : minStock;
  }
  return minStock;
}

export function sortBoxesFEFO<T extends { expiryDate: string; createdAt?: string | Date }>(
  boxes: T[],
): T[] {
  return [...boxes].sort((a, b) => {
    const expCmp = (a.expiryDate || '9999-12-31').localeCompare(b.expiryDate || '9999-12-31');
    if (expCmp !== 0) return expCmp;
    const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    return aTime - bTime;
  });
}

export function computeLiveMedicationState(med: MedicationLike, now: Date = new Date()) {
  const elapsed =
    med.discountMode === 'auto'
      ? calculateElapsedScheduledUnits(med.scheduleTimes, med.referenceTimestamp, now)
      : 0;
  const currentStock = Math.max(0, roundUnits((Number(med.stockBase) || 0) - elapsed));
  const dailyDose = calculateDailyDose(med.scheduleTimes);
  const effectiveMinUnits = getEffectiveMinUnits(med);
  const daysRemaining = dailyDose > 0 ? Math.floor(currentStock / dailyDose) : null;

  // Virtually distribute elapsed consumption across boxes in FEFO order
  const sorted = sortBoxesFEFO(med.boxes ?? []);
  let toConsume = elapsed;
  const liveBoxes = sorted.map((box) => {
    let rem = Number(box.remainingUnits) || 0;
    if (toConsume > 0 && rem > 0) {
      const deducted = Math.min(rem, toConsume);
      rem = roundUnits(rem - deducted);
      toConsume = roundUnits(toConsume - deducted);
    }
    return {
      ...box,
      liveRemainingUnits: rem,
    };
  });

  const needsPurchase = currentStock <= effectiveMinUnits;
  const unitsPerBox = Math.max(1, Number(med.unitsPerBox) || 30);
  const targetUnits = Math.max(effectiveMinUnits * 2, unitsPerBox);
  const recommendedBoxes = needsPurchase
    ? Math.max(1, Math.ceil((targetUnits - currentStock) / unitsPerBox))
    : 0;

  const formatLocalIsoDate = (d: Date) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };
  const todayIso = formatLocalIsoDate(now);
  const in30Date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 30);
  const in30Days = formatLocalIsoDate(in30Date);

  const activeBoxes = liveBoxes.filter((b) => b.liveRemainingUnits > 0);
  const hasExpiredBox = activeBoxes.some((b) => b.expiryDate < todayIso);
  const hasExpiringSoonBox = activeBoxes.some(
    (b) => b.expiryDate >= todayIso && b.expiryDate <= in30Days,
  );

  let status: 'ok' | 'warning' | 'critical' = 'ok';
  if (currentStock <= effectiveMinUnits || hasExpiredBox) {
    status = 'critical';
  } else if (currentStock <= effectiveMinUnits * 1.5 || hasExpiringSoonBox) {
    status = 'warning';
  }

  return {
    currentStock,
    elapsedUnits: elapsed,
    dailyDose,
    effectiveMinUnits,
    daysRemaining,
    needsPurchase,
    recommendedBoxes,
    hasExpiredBox,
    hasExpiringSoonBox,
    status,
    liveBoxes,
  };
}

import type { Patient } from '../types/ptu';

export interface PtuExpiryStatus {
  expiryDate: string;
  formattedExpiryDate: string;
  daysUntilExpiry: number;
  alertEnabled: boolean;
  alertDaysBefore: number;
  alertStartDateFormatted: string;
  isExpired: boolean;
  isExpiringToday: boolean;
  shouldAlert: boolean;
  severity: 'expired' | 'urgent' | 'warning' | 'ok';
  shortLabel: string;
}

export function parseLocalDateOnly(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const d = new Date(year, month - 1, day);
  if (
    Number.isNaN(d.getTime()) ||
    d.getFullYear() !== year ||
    d.getMonth() !== month - 1 ||
    d.getDate() !== day
  ) {
    return null;
  }
  return d;
}

export function formatSpanishDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!match) return iso;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

export function computeAlertStartDateFormatted(
  expiryIso: string,
  daysBefore: number,
): string | null {
  const expiry = parseLocalDateOnly(expiryIso);
  if (!expiry) return null;
  const safeDays = Math.max(0, Math.min(365, Math.round(daysBefore) || 0));
  const start = new Date(expiry.getFullYear(), expiry.getMonth(), expiry.getDate() - safeDays);
  const dd = String(start.getDate()).padStart(2, '0');
  const mm = String(start.getMonth() + 1).padStart(2, '0');
  const yyyy = start.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

export function getPtuExpiryStatus(
  patient: Pick<Patient, 'ptuExpiryDate' | 'ptuAlertEnabled' | 'ptuAlertDaysBefore'>,
  now: Date = new Date(),
): PtuExpiryStatus | null {
  const expiry = parseLocalDateOnly(patient.ptuExpiryDate);
  if (!expiry || !patient.ptuExpiryDate) return null;

  const todayLocal = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const msPerDay = 24 * 60 * 60 * 1000;
  const daysUntilExpiry = Math.round((expiry.getTime() - todayLocal.getTime()) / msPerDay);

  const alertEnabled = Boolean(patient.ptuAlertEnabled);
  const alertDaysBefore = Math.max(1, Math.min(365, Math.round(patient.ptuAlertDaysBefore || 15)));

  const isExpired = daysUntilExpiry < 0;
  const isExpiringToday = daysUntilExpiry === 0;
  const shouldAlert = alertEnabled && daysUntilExpiry <= alertDaysBefore;

  let severity: PtuExpiryStatus['severity'] = 'ok';
  if (isExpired) {
    severity = 'expired';
  } else if (isExpiringToday || (shouldAlert && daysUntilExpiry <= 7)) {
    severity = 'urgent';
  } else if (shouldAlert) {
    severity = 'warning';
  }

  const formattedExpiryDate = formatSpanishDate(patient.ptuExpiryDate);
  let shortLabel: string;
  if (daysUntilExpiry < -1) {
    shortLabel = `PTU caducado hace ${Math.abs(daysUntilExpiry)} días`;
  } else if (daysUntilExpiry === -1) {
    shortLabel = 'PTU caducado ayer';
  } else if (daysUntilExpiry === 0) {
    shortLabel = 'PTU caduca hoy';
  } else if (daysUntilExpiry === 1) {
    shortLabel = 'PTU caduca mañana';
  } else if (shouldAlert) {
    shortLabel = `PTU caduca en ${daysUntilExpiry} días`;
  } else {
    shortLabel = `PTU vigente hasta ${formattedExpiryDate}`;
  }

  return {
    expiryDate: patient.ptuExpiryDate,
    formattedExpiryDate,
    daysUntilExpiry,
    alertEnabled,
    alertDaysBefore,
    alertStartDateFormatted:
      computeAlertStartDateFormatted(patient.ptuExpiryDate, alertDaysBefore) || formattedExpiryDate,
    isExpired,
    isExpiringToday,
    shouldAlert,
    severity,
    shortLabel,
  };
}

export function getTodayLocalKey(now: Date = new Date()): string {
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

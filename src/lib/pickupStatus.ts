import { parseLocalDateOnly } from './ptuExpiry';
import type { Medication } from '../types/ptu';

export interface MedicationPickupState {
  nextPickupDate: string | null;
  daysUntilPickup: number | null;
  formattedDayMonth: string | null;
  canPickupToday: boolean;
  isWithinSevenDays: boolean;
  shouldShowInPharmacy: boolean;
  badgeTone: 'green' | 'amber' | 'red';
  badgeLabel: string;
}

export function formatDayMonth(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!match) return null;
  return `${match[3]}/${match[2]}`;
}

export function getMedicationPickupState(
  med: Pick<Medication, 'nextPickupDate'>,
  live: { currentStock: number; needsPurchase: boolean },
  now: Date = new Date(),
): MedicationPickupState {
  const iso = med.nextPickupDate ? med.nextPickupDate.trim() : null;
  const pickupDate = parseLocalDateOnly(iso);

  if (!iso || !pickupDate) {
    return {
      nextPickupDate: null,
      daysUntilPickup: null,
      formattedDayMonth: null,
      canPickupToday: true,
      isWithinSevenDays: false,
      shouldShowInPharmacy: live.needsPurchase,
      badgeTone: 'green',
      badgeLabel: 'Disponible para sacar',
    };
  }

  const todayLocal = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const msPerDay = 24 * 60 * 60 * 1000;
  const daysUntilPickup = Math.round((pickupDate.getTime() - todayLocal.getTime()) / msPerDay);
  const formattedDayMonth = formatDayMonth(iso) || iso;

  const canPickupToday = daysUntilPickup <= 0;
  const isWithinSevenDays = daysUntilPickup <= 7;
  const shouldShowInPharmacy = live.needsPurchase || isWithinSevenDays;

  if (canPickupToday) {
    return {
      nextPickupDate: iso,
      daysUntilPickup,
      formattedDayMonth,
      canPickupToday: true,
      isWithinSevenDays: true,
      shouldShowInPharmacy,
      badgeTone: 'green',
      badgeLabel: 'Disponible para sacar',
    };
  }

  if (live.currentStock <= 0) {
    return {
      nextPickupDate: iso,
      daysUntilPickup,
      formattedDayMonth,
      canPickupToday: false,
      isWithinSevenDays,
      shouldShowInPharmacy,
      badgeTone: 'red',
      badgeLabel: `Sin stock · Esperar al ${formattedDayMonth}`,
    };
  }

  const daysText =
    daysUntilPickup === 1 ? 'falta 1 día' : `faltan ${daysUntilPickup} días`;

  return {
    nextPickupDate: iso,
    daysUntilPickup,
    formattedDayMonth,
    canPickupToday: false,
    isWithinSevenDays,
    shouldShowInPharmacy,
    badgeTone: 'amber',
    badgeLabel: `Disponible el ${formattedDayMonth} · ${daysText}`,
  };
}

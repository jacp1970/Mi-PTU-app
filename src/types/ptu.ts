export interface ScheduleTime {
  time: string;
  dose: number;
}

export interface UserProfile {
  id: number;
  uid: string;
  email: string;
  displayName: string | null;
  photoUrl: string | null;
}

export interface FamilyMember {
  id: string;
  userId: string;
  role: string;
  joinedAt: string;
  email: string;
  displayName: string | null;
  photoUrl: string | null;
}

export interface FamilyGroupSummary {
  id: string;
  name: string;
  inviteCode: string;
  createdBy: string;
  createdAt: string;
  role: string;
  members: FamilyMember[];
  patientCount: number;
}

export interface Patient {
  id: string;
  familyGroupId: string;
  name: string;
  birthDate: string | null;
  cipCode: string | null;
  notes: string | null;
  healthCardUrl: string | null;
  healthCardMime: string | null;
  healthCardFilename: string | null;
  ptuExpiryDate: string | null;
  ptuAlertEnabled: boolean;
  ptuAlertDaysBefore: number;
  createdAt: string;
}

export interface MedicationBox {
  id: string;
  medicationId: string;
  batchCode: string;
  expiryDate: string;
  initialUnits: number;
  remainingUnits: number;
  createdAt: string;
}

export interface Medication {
  id: string;
  patientId: string;
  cnCode: string | null;
  name: string;
  activeIngredient: string | null;
  dosePerUnit: string | null;
  indication: string | null;
  discountMode: 'auto' | 'manual';
  scheduleTimes: ScheduleTime[];
  minStock: number;
  minStockType: 'units' | 'days';
  stockBase: number;
  referenceTimestamp: string;
  unitsPerBox: number;
  nextPickupDate: string | null;
  createdAt: string;
  boxes: MedicationBox[];
}

export interface GroupFullState {
  group: {
    id: string;
    name: string;
    inviteCode: string;
    createdBy: string;
    createdAt: string;
  };
  members: FamilyMember[];
  patients: Patient[];
  medications: Medication[];
}

export interface CimaMedication {
  cnCode: string;
  name: string;
  presentationName: string;
  activeIngredient: string;
  dosePerUnit: string;
  unitsPerBox: number;
  indication: string;
  lab: string;
}

export interface ExtractedPtuMedication {
  name: string;
  cnCode: string;
  activeIngredient: string;
  dosePerUnit: string;
  indication: string;
  discountMode: 'auto' | 'manual';
  scheduleTimes: ScheduleTime[];
  unitsPerBox: number;
  minStock: number;
  next_pickup_date?: string | null;
}

export type AppTab = 'botiquin' | 'farmacia' | 'pacientes' | 'familia';

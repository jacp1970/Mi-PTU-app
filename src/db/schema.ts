import { relations } from 'drizzle-orm';
import {
  doublePrecision,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export interface ScheduleTime {
  time: string; // HH:MM
  dose: number; // e.g., 1, 0.5, 2
}

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name'),
  photoUrl: text('photo_url'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const familyGroups = pgTable('family_groups', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  inviteCode: text('invite_code').notNull().unique(),
  createdBy: text('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const familyMembers = pgTable(
  'family_members',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    familyGroupId: uuid('family_group_id')
      .notNull()
      .references(() => familyGroups.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'cascade' }),
    role: text('role').notNull().default('admin'),
    joinedAt: timestamp('joined_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('family_members_group_user_idx').on(table.familyGroupId, table.userId),
  ],
);

export const patients = pgTable('patients', {
  id: uuid('id').defaultRandom().primaryKey(),
  familyGroupId: uuid('family_group_id')
    .notNull()
    .references(() => familyGroups.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  birthDate: text('birth_date'),
  cipCode: text('cip_code'),
  notes: text('notes'),
  healthCardUrl: text('health_card_url'),
  healthCardData: text('health_card_data'),
  healthCardMime: text('health_card_mime'),
  healthCardFilename: text('health_card_filename'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const medications = pgTable('medications', {
  id: uuid('id').defaultRandom().primaryKey(),
  patientId: uuid('patient_id')
    .notNull()
    .references(() => patients.id, { onDelete: 'cascade' }),
  cnCode: text('cn_code'),
  name: text('name').notNull(),
  activeIngredient: text('active_ingredient'),
  dosePerUnit: text('dose_per_unit'),
  indication: text('indication'),
  discountMode: text('discount_mode').notNull().default('auto'), // 'auto' | 'manual'
  scheduleTimes: jsonb('schedule_times').$type<ScheduleTime[]>().notNull().default([]),
  minStock: doublePrecision('min_stock').notNull().default(10),
  minStockType: text('min_stock_type').notNull().default('units'), // 'units' | 'days'
  stockBase: doublePrecision('stock_base').notNull().default(0),
  referenceTimestamp: timestamp('reference_timestamp', { withTimezone: true })
    .defaultNow()
    .notNull(),
  unitsPerBox: doublePrecision('units_per_box').notNull().default(30),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const medicationBoxes = pgTable('medication_boxes', {
  id: uuid('id').defaultRandom().primaryKey(),
  medicationId: uuid('medication_id')
    .notNull()
    .references(() => medications.id, { onDelete: 'cascade' }),
  batchCode: text('batch_code').notNull(),
  expiryDate: text('expiry_date').notNull(), // YYYY-MM-DD
  initialUnits: doublePrecision('initial_units').notNull(),
  remainingUnits: doublePrecision('remaining_units').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const usersRelations = relations(users, ({ many }) => ({
  memberships: many(familyMembers),
}));

export const familyGroupsRelations = relations(familyGroups, ({ many }) => ({
  members: many(familyMembers),
  patients: many(patients),
}));

export const familyMembersRelations = relations(familyMembers, ({ one }) => ({
  group: one(familyGroups, {
    fields: [familyMembers.familyGroupId],
    references: [familyGroups.id],
  }),
  user: one(users, {
    fields: [familyMembers.userId],
    references: [users.uid],
  }),
}));

export const patientsRelations = relations(patients, ({ one, many }) => ({
  group: one(familyGroups, {
    fields: [patients.familyGroupId],
    references: [familyGroups.id],
  }),
  medications: many(medications),
}));

export const medicationsRelations = relations(medications, ({ one, many }) => ({
  patient: one(patients, {
    fields: [medications.patientId],
    references: [patients.id],
  }),
  boxes: many(medicationBoxes),
}));

export const medicationBoxesRelations = relations(medicationBoxes, ({ one }) => ({
  medication: one(medications, {
    fields: [medicationBoxes.medicationId],
    references: [medications.id],
  }),
}));

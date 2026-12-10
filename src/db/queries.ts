import crypto from 'crypto';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { db } from './index.ts';
import {
  familyGroups,
  familyMembers,
  medicationBoxes,
  medications,
  patients,
  users,
  type ScheduleTime,
} from './schema.ts';
import {
  calculateElapsedScheduledUnits,
  roundUnits,
  sortBoxesFEFO,
} from '../lib/stockMath.ts';

function generateInviteCode(): string {
  return crypto.randomBytes(6).toString('base64url').toUpperCase();
}

export async function upsertUser(
  uid: string,
  email: string,
  displayName?: string | null,
  photoUrl?: string | null,
) {
  try {
    const result = await db
      .insert(users)
      .values({
        uid,
        email,
        displayName: displayName ?? null,
        photoUrl: photoUrl ?? null,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email,
          displayName: displayName ?? null,
          photoUrl: photoUrl ?? null,
        },
      })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database user upsert failed:', error);
    throw new Error('Error al sincronizar el perfil de usuario.', { cause: error });
  }
}

export async function isUserInGroup(uid: string, familyGroupId: string): Promise<boolean> {
  try {
    const rows = await db
      .select({ id: familyMembers.id })
      .from(familyMembers)
      .where(
        and(
          eq(familyMembers.familyGroupId, familyGroupId),
          eq(familyMembers.userId, uid),
        ),
      )
      .limit(1);
    return rows.length > 0;
  } catch (error) {
    console.error('Membership check failed:', error);
    throw new Error('Error al verificar los permisos del grupo familiar.', { cause: error });
  }
}

export async function getUserGroups(uid: string) {
  try {
    const memberships = await db
      .select({
        groupId: familyGroups.id,
        name: familyGroups.name,
        inviteCode: familyGroups.inviteCode,
        createdBy: familyGroups.createdBy,
        createdAt: familyGroups.createdAt,
        role: familyMembers.role,
        joinedAt: familyMembers.joinedAt,
      })
      .from(familyMembers)
      .innerJoin(familyGroups, eq(familyMembers.familyGroupId, familyGroups.id))
      .where(eq(familyMembers.userId, uid))
      .orderBy(asc(familyGroups.createdAt));

    if (memberships.length === 0) return [];

    const groupIds = memberships.map((m) => m.groupId);

    const allMembers = await db
      .select({
        id: familyMembers.id,
        familyGroupId: familyMembers.familyGroupId,
        userId: familyMembers.userId,
        role: familyMembers.role,
        joinedAt: familyMembers.joinedAt,
        email: users.email,
        displayName: users.displayName,
        photoUrl: users.photoUrl,
      })
      .from(familyMembers)
      .innerJoin(users, eq(familyMembers.userId, users.uid))
      .where(inArray(familyMembers.familyGroupId, groupIds));

    const allPatients = await db
      .select({
        id: patients.id,
        familyGroupId: patients.familyGroupId,
      })
      .from(patients)
      .where(inArray(patients.familyGroupId, groupIds));

    return memberships.map((g) => ({
      id: g.groupId,
      name: g.name,
      inviteCode: g.inviteCode,
      createdBy: g.createdBy,
      createdAt: g.createdAt,
      role: g.role,
      members: allMembers.filter((m) => m.familyGroupId === g.groupId),
      patientCount: allPatients.filter((p) => p.familyGroupId === g.groupId).length,
    }));
  } catch (error) {
    console.error('Failed to get user groups:', error);
    throw new Error('Error al obtener tus grupos familiares.', { cause: error });
  }
}

export async function createFamilyGroup(uid: string, name: string) {
  try {
    const inviteCode = generateInviteCode();
    const [group] = await db
      .insert(familyGroups)
      .values({
        name: name.trim(),
        inviteCode,
        createdBy: uid,
      })
      .returning();

    await db.insert(familyMembers).values({
      familyGroupId: group.id,
      userId: uid,
      role: 'admin',
    });

    return group;
  } catch (error) {
    console.error('Failed to create family group:', error);
    throw new Error('No se pudo crear el grupo familiar.', { cause: error });
  }
}

export async function renameFamilyGroup(familyGroupId: string, name: string) {
  try {
    const [updated] = await db
      .update(familyGroups)
      .set({ name: name.trim() })
      .where(eq(familyGroups.id, familyGroupId))
      .returning();
    return updated ?? null;
  } catch (error) {
    console.error('Failed to rename family group:', error);
    throw new Error('No se pudo actualizar el nombre del grupo.', { cause: error });
  }
}

export async function regenerateInviteCode(familyGroupId: string) {
  try {
    const newCode = generateInviteCode();
    const [updated] = await db
      .update(familyGroups)
      .set({ inviteCode: newCode })
      .where(eq(familyGroups.id, familyGroupId))
      .returning();
    return updated ?? null;
  } catch (error) {
    console.error('Failed to regenerate invite code:', error);
    throw new Error('No se pudo generar un nuevo código de invitación.', { cause: error });
  }
}

export async function getInvitePreview(inviteCode: string) {
  try {
    const [group] = await db
      .select({
        id: familyGroups.id,
        name: familyGroups.name,
        inviteCode: familyGroups.inviteCode,
      })
      .from(familyGroups)
      .where(eq(familyGroups.inviteCode, inviteCode.trim().toUpperCase()))
      .limit(1);
    return group ?? null;
  } catch (error) {
    console.error('Failed to fetch invite preview:', error);
    throw new Error('No se pudo comprobar la invitación.', { cause: error });
  }
}

export async function joinGroupByInviteCode(uid: string, inviteCode: string) {
  try {
    const [group] = await db
      .select()
      .from(familyGroups)
      .where(eq(familyGroups.inviteCode, inviteCode.trim().toUpperCase()))
      .limit(1);

    if (!group) return null;

    await db
      .insert(familyMembers)
      .values({
        familyGroupId: group.id,
        userId: uid,
        role: 'admin',
      })
      .onConflictDoNothing();

    return group;
  } catch (error) {
    console.error('Failed to join family group:', error);
    throw new Error('No se pudo unir al grupo familiar.', { cause: error });
  }
}

export async function leaveFamilyGroup(uid: string, familyGroupId: string) {
  try {
    await db
      .delete(familyMembers)
      .where(
        and(
          eq(familyMembers.familyGroupId, familyGroupId),
          eq(familyMembers.userId, uid),
        ),
      );
  } catch (error) {
    console.error('Failed to leave group:', error);
    throw new Error('No se pudo abandonar el grupo.', { cause: error });
  }
}

export async function deleteFamilyGroup(familyGroupId: string) {
  try {
    await db.delete(familyGroups).where(eq(familyGroups.id, familyGroupId));
  } catch (error) {
    console.error('Failed to delete family group:', error);
    throw new Error('No se pudo eliminar el grupo familiar.', { cause: error });
  }
}

export async function getGroupFullState(familyGroupId: string) {
  try {
    const [group] = await db
      .select()
      .from(familyGroups)
      .where(eq(familyGroups.id, familyGroupId))
      .limit(1);

    if (!group) return null;

    const members = await db
      .select({
        id: familyMembers.id,
        userId: familyMembers.userId,
        role: familyMembers.role,
        joinedAt: familyMembers.joinedAt,
        email: users.email,
        displayName: users.displayName,
        photoUrl: users.photoUrl,
      })
      .from(familyMembers)
      .innerJoin(users, eq(familyMembers.userId, users.uid))
      .where(eq(familyMembers.familyGroupId, familyGroupId))
      .orderBy(asc(familyMembers.joinedAt));

    const patientRows = await db
      .select({
        id: patients.id,
        familyGroupId: patients.familyGroupId,
        name: patients.name,
        birthDate: patients.birthDate,
        cipCode: patients.cipCode,
        notes: patients.notes,
        healthCardUrl: patients.healthCardUrl,
        healthCardMime: patients.healthCardMime,
        healthCardFilename: patients.healthCardFilename,
        createdAt: patients.createdAt,
      })
      .from(patients)
      .where(eq(patients.familyGroupId, familyGroupId))
      .orderBy(asc(patients.createdAt));

    const patientIds = patientRows.map((p) => p.id);
    const medRows =
      patientIds.length > 0
        ? await db
            .select()
            .from(medications)
            .where(inArray(medications.patientId, patientIds))
            .orderBy(asc(medications.name))
        : [];

    const medIds = medRows.map((m) => m.id);
    const boxRows =
      medIds.length > 0
        ? await db
            .select()
            .from(medicationBoxes)
            .where(inArray(medicationBoxes.medicationId, medIds))
            .orderBy(asc(medicationBoxes.expiryDate), asc(medicationBoxes.createdAt))
        : [];

    const boxesByMed = new Map<string, typeof boxRows>();
    for (const box of boxRows) {
      const list = boxesByMed.get(box.medicationId) ?? [];
      list.push(box);
      boxesByMed.set(box.medicationId, list);
    }

    const enrichedMeds = medRows.map((m) => ({
      ...m,
      boxes: boxesByMed.get(m.id) ?? [],
    }));

    return {
      group,
      members,
      patients: patientRows,
      medications: enrichedMeds,
    };
  } catch (error) {
    console.error('Failed to load group state:', error);
    throw new Error('Error al cargar los datos del grupo familiar.', { cause: error });
  }
}

export async function createPatient(
  familyGroupId: string,
  data: {
    name: string;
    birthDate?: string | null;
    cipCode?: string | null;
    notes?: string | null;
  },
) {
  try {
    const [created] = await db
      .insert(patients)
      .values({
        familyGroupId,
        name: data.name.trim(),
        birthDate: data.birthDate?.trim() || null,
        cipCode: data.cipCode?.trim() || null,
        notes: data.notes?.trim() || null,
      })
      .returning({
        id: patients.id,
        familyGroupId: patients.familyGroupId,
        name: patients.name,
        birthDate: patients.birthDate,
        cipCode: patients.cipCode,
        notes: patients.notes,
        healthCardUrl: patients.healthCardUrl,
        healthCardMime: patients.healthCardMime,
        healthCardFilename: patients.healthCardFilename,
        createdAt: patients.createdAt,
      });
    return created;
  } catch (error) {
    console.error('Failed to create patient:', error);
    throw new Error('No se pudo crear el perfil del paciente.', { cause: error });
  }
}

export async function getPatientWithGroup(patientId: string) {
  try {
    const [patient] = await db
      .select()
      .from(patients)
      .where(eq(patients.id, patientId))
      .limit(1);
    return patient ?? null;
  } catch (error) {
    console.error('Failed to fetch patient:', error);
    throw new Error('Error al consultar el paciente.', { cause: error });
  }
}

export async function updatePatient(
  patientId: string,
  data: {
    name?: string;
    birthDate?: string | null;
    cipCode?: string | null;
    notes?: string | null;
  },
) {
  try {
    const patch: Record<string, unknown> = {};
    if (data.name !== undefined) patch.name = data.name.trim();
    if (data.birthDate !== undefined) patch.birthDate = data.birthDate?.trim() || null;
    if (data.cipCode !== undefined) patch.cipCode = data.cipCode?.trim() || null;
    if (data.notes !== undefined) patch.notes = data.notes?.trim() || null;

    const [updated] = await db
      .update(patients)
      .set(patch)
      .where(eq(patients.id, patientId))
      .returning({
        id: patients.id,
        familyGroupId: patients.familyGroupId,
        name: patients.name,
        birthDate: patients.birthDate,
        cipCode: patients.cipCode,
        notes: patients.notes,
        healthCardUrl: patients.healthCardUrl,
        healthCardMime: patients.healthCardMime,
        healthCardFilename: patients.healthCardFilename,
        createdAt: patients.createdAt,
      });
    return updated ?? null;
  } catch (error) {
    console.error('Failed to update patient:', error);
    throw new Error('No se pudo actualizar el paciente.', { cause: error });
  }
}

export async function savePatientHealthCard(
  patientId: string,
  base64Data: string,
  mimeType: string,
  filename: string,
) {
  try {
    const url = `/api/patients/${patientId}/health-card?v=${Date.now()}`;
    const [updated] = await db
      .update(patients)
      .set({
        healthCardUrl: url,
        healthCardData: base64Data,
        healthCardMime: mimeType,
        healthCardFilename: filename,
      })
      .where(eq(patients.id, patientId))
      .returning({
        id: patients.id,
        familyGroupId: patients.familyGroupId,
        healthCardUrl: patients.healthCardUrl,
        healthCardMime: patients.healthCardMime,
        healthCardFilename: patients.healthCardFilename,
      });
    return updated ?? null;
  } catch (error) {
    console.error('Failed to save health card:', error);
    throw new Error('No se pudo guardar la tarjeta sanitaria.', { cause: error });
  }
}

export async function deletePatientHealthCard(patientId: string) {
  try {
    const [updated] = await db
      .update(patients)
      .set({
        healthCardUrl: null,
        healthCardData: null,
        healthCardMime: null,
        healthCardFilename: null,
      })
      .where(eq(patients.id, patientId))
      .returning({ id: patients.id, familyGroupId: patients.familyGroupId });
    return updated ?? null;
  } catch (error) {
    console.error('Failed to delete health card:', error);
    throw new Error('No se pudo eliminar la tarjeta sanitaria.', { cause: error });
  }
}

export async function deletePatient(patientId: string) {
  try {
    const [deleted] = await db
      .delete(patients)
      .where(eq(patients.id, patientId))
      .returning({ id: patients.id, familyGroupId: patients.familyGroupId });
    return deleted ?? null;
  } catch (error) {
    console.error('Failed to delete patient:', error);
    throw new Error('No se pudo eliminar el paciente.', { cause: error });
  }
}

export async function getMedicationWithOwnership(medicationId: string) {
  try {
    const rows = await db
      .select({
        medication: medications,
        familyGroupId: patients.familyGroupId,
      })
      .from(medications)
      .innerJoin(patients, eq(medications.patientId, patients.id))
      .where(eq(medications.id, medicationId))
      .limit(1);
    return rows[0] ?? null;
  } catch (error) {
    console.error('Failed to fetch medication ownership:', error);
    throw new Error('Error al consultar el medicamento.', { cause: error });
  }
}

/**
 * Anti-descuadre helper: freezes elapsed auto-doses into boxes (FEFO order)
 * and returns the frozen stock_base and updated boxes as of `now`.
 */
async function freezeMedicationStock(medicationId: string, now: Date) {
  const [med] = await db
    .select()
    .from(medications)
    .where(eq(medications.id, medicationId))
    .limit(1);
  if (!med) return null;

  const boxes = await db
    .select()
    .from(medicationBoxes)
    .where(eq(medicationBoxes.medicationId, medicationId))
    .orderBy(asc(medicationBoxes.expiryDate), asc(medicationBoxes.createdAt));

  const elapsed =
    med.discountMode === 'auto'
      ? calculateElapsedScheduledUnits(med.scheduleTimes, med.referenceTimestamp, now)
      : 0;

  let remainingToConsume = elapsed;
  const sorted = sortBoxesFEFO(boxes);

  if (remainingToConsume > 0) {
    for (const box of sorted) {
      if (remainingToConsume <= 0) break;
      if (box.remainingUnits <= 0) continue;
      const take = Math.min(box.remainingUnits, remainingToConsume);
      const nextRem = roundUnits(box.remainingUnits - take);
      remainingToConsume = roundUnits(remainingToConsume - take);
      box.remainingUnits = nextRem;
      await db
        .update(medicationBoxes)
        .set({ remainingUnits: nextRem })
        .where(eq(medicationBoxes.id, box.id));
    }
  }

  const frozenStock = Math.max(0, roundUnits(med.stockBase - elapsed));
  return { med, boxes: sorted, frozenStock };
}

export async function createMedication(
  patientId: string,
  data: {
    cnCode?: string | null;
    name: string;
    activeIngredient?: string | null;
    dosePerUnit?: string | null;
    indication?: string | null;
    discountMode?: 'auto' | 'manual';
    scheduleTimes?: ScheduleTime[];
    minStock?: number;
    minStockType?: 'units' | 'days';
    unitsPerBox?: number;
    initialBox?: {
      batchCode: string;
      expiryDate: string;
      initialUnits: number;
    } | null;
  },
) {
  try {
    const now = new Date();
    const initialUnits = data.initialBox ? Math.max(0, Number(data.initialBox.initialUnits) || 0) : 0;

    const [created] = await db
      .insert(medications)
      .values({
        patientId,
        cnCode: data.cnCode?.trim() || null,
        name: data.name.trim(),
        activeIngredient: data.activeIngredient?.trim() || null,
        dosePerUnit: data.dosePerUnit?.trim() || null,
        indication: data.indication?.trim() || null,
        discountMode: data.discountMode === 'manual' ? 'manual' : 'auto',
        scheduleTimes: Array.isArray(data.scheduleTimes) ? data.scheduleTimes : [],
        minStock: Number(data.minStock) >= 0 ? Number(data.minStock) : 10,
        minStockType: data.minStockType === 'days' ? 'days' : 'units',
        stockBase: initialUnits,
        referenceTimestamp: now,
        unitsPerBox: Number(data.unitsPerBox) > 0 ? Number(data.unitsPerBox) : 30,
      })
      .returning();

    const boxes = [];
    if (data.initialBox && data.initialBox.expiryDate) {
      const [box] = await db
        .insert(medicationBoxes)
        .values({
          medicationId: created.id,
          batchCode: data.initialBox.batchCode?.trim() || 'LOTE-1',
          expiryDate: data.initialBox.expiryDate.trim(),
          initialUnits,
          remainingUnits: initialUnits,
        })
        .returning();
      boxes.push(box);
    }

    return { ...created, boxes };
  } catch (error) {
    console.error('Failed to create medication:', error);
    throw new Error('No se pudo crear el medicamento.', { cause: error });
  }
}

export async function updateMedication(
  medicationId: string,
  data: {
    cnCode?: string | null;
    name?: string;
    activeIngredient?: string | null;
    dosePerUnit?: string | null;
    indication?: string | null;
    discountMode?: 'auto' | 'manual';
    scheduleTimes?: ScheduleTime[];
    minStock?: number;
    minStockType?: 'units' | 'days';
    unitsPerBox?: number;
    adjustedStock?: number;
  },
) {
  try {
    const now = new Date();
    const frozen = await freezeMedicationStock(medicationId, now);
    if (!frozen) return null;

    let nextStockBase = frozen.frozenStock;

    // If user explicitly adjusted stock manually, reconcile boxes FEFO/LIFO
    if (data.adjustedStock !== undefined && Number.isFinite(Number(data.adjustedStock))) {
      const target = Math.max(0, roundUnits(Number(data.adjustedStock)));
      const diff = roundUnits(target - frozen.frozenStock);
      if (diff < 0) {
        let toRemove = Math.abs(diff);
        for (const box of frozen.boxes) {
          if (toRemove <= 0) break;
          if (box.remainingUnits <= 0) continue;
          const take = Math.min(box.remainingUnits, toRemove);
          const nextRem = roundUnits(box.remainingUnits - take);
          toRemove = roundUnits(toRemove - take);
          await db
            .update(medicationBoxes)
            .set({ remainingUnits: nextRem })
            .where(eq(medicationBoxes.id, box.id));
        }
      } else if (diff > 0 && frozen.boxes.length > 0) {
        // Add difference to the latest-expiring box
        const lastBox = frozen.boxes[frozen.boxes.length - 1];
        await db
          .update(medicationBoxes)
          .set({ remainingUnits: roundUnits(lastBox.remainingUnits + diff) })
          .where(eq(medicationBoxes.id, lastBox.id));
      }
      nextStockBase = target;
    }

    const patch: Record<string, unknown> = {
      stockBase: nextStockBase,
      referenceTimestamp: now,
    };
    if (data.cnCode !== undefined) patch.cnCode = data.cnCode?.trim() || null;
    if (data.name !== undefined) patch.name = data.name.trim();
    if (data.activeIngredient !== undefined)
      patch.activeIngredient = data.activeIngredient?.trim() || null;
    if (data.dosePerUnit !== undefined) patch.dosePerUnit = data.dosePerUnit?.trim() || null;
    if (data.indication !== undefined) patch.indication = data.indication?.trim() || null;
    if (data.discountMode !== undefined)
      patch.discountMode = data.discountMode === 'manual' ? 'manual' : 'auto';
    if (data.scheduleTimes !== undefined) patch.scheduleTimes = data.scheduleTimes;
    if (data.minStock !== undefined) patch.minStock = Math.max(0, Number(data.minStock) || 0);
    if (data.minStockType !== undefined)
      patch.minStockType = data.minStockType === 'days' ? 'days' : 'units';
    if (data.unitsPerBox !== undefined)
      patch.unitsPerBox = Math.max(1, Number(data.unitsPerBox) || 30);

    const [updated] = await db
      .update(medications)
      .set(patch)
      .where(eq(medications.id, medicationId))
      .returning();

    return updated ?? null;
  } catch (error) {
    console.error('Failed to update medication:', error);
    throw new Error('No se pudo actualizar el medicamento.', { cause: error });
  }
}

export async function consumeMedicationDose(medicationId: string, amount: number) {
  try {
    const now = new Date();
    const frozen = await freezeMedicationStock(medicationId, now);
    if (!frozen) return null;

    const deduct = Math.max(0, roundUnits(amount));
    let toRemove = deduct;

    for (const box of frozen.boxes) {
      if (toRemove <= 0) break;
      if (box.remainingUnits <= 0) continue;
      const take = Math.min(box.remainingUnits, toRemove);
      const nextRem = roundUnits(box.remainingUnits - take);
      toRemove = roundUnits(toRemove - take);
      await db
        .update(medicationBoxes)
        .set({ remainingUnits: nextRem })
        .where(eq(medicationBoxes.id, box.id));
    }

    const nextStockBase = Math.max(0, roundUnits(frozen.frozenStock - deduct));
    const [updated] = await db
      .update(medications)
      .set({
        stockBase: nextStockBase,
        referenceTimestamp: now,
      })
      .where(eq(medications.id, medicationId))
      .returning();

    return updated ?? null;
  } catch (error) {
    console.error('Failed to deduct medication dose:', error);
    throw new Error('No se pudo descontar la dosis.', { cause: error });
  }
}

export async function addMedicationBox(
  medicationId: string,
  data: {
    batchCode: string;
    expiryDate: string;
    initialUnits: number;
  },
) {
  try {
    const now = new Date();
    const frozen = await freezeMedicationStock(medicationId, now);
    if (!frozen) return null;

    const units = Math.max(0.5, roundUnits(Number(data.initialUnits) || 0));
    const [box] = await db
      .insert(medicationBoxes)
      .values({
        medicationId,
        batchCode: data.batchCode.trim() || `LOTE-${Date.now().toString().slice(-4)}`,
        expiryDate: data.expiryDate.trim(),
        initialUnits: units,
        remainingUnits: units,
      })
      .returning();

    const nextStockBase = roundUnits(frozen.frozenStock + units);
    await db
      .update(medications)
      .set({
        stockBase: nextStockBase,
        referenceTimestamp: now,
      })
      .where(eq(medications.id, medicationId));

    return box;
  } catch (error) {
    console.error('Failed to add medication box:', error);
    throw new Error('No se pudo registrar la caja nueva.', { cause: error });
  }
}

export async function getBoxWithOwnership(boxId: string) {
  try {
    const rows = await db
      .select({
        box: medicationBoxes,
        familyGroupId: patients.familyGroupId,
      })
      .from(medicationBoxes)
      .innerJoin(medications, eq(medicationBoxes.medicationId, medications.id))
      .innerJoin(patients, eq(medications.patientId, patients.id))
      .where(eq(medicationBoxes.id, boxId))
      .limit(1);
    return rows[0] ?? null;
  } catch (error) {
    console.error('Failed to fetch box ownership:', error);
    throw new Error('Error al consultar la caja.', { cause: error });
  }
}

export async function deleteMedicationBox(boxId: string) {
  try {
    const [box] = await db
      .select()
      .from(medicationBoxes)
      .where(eq(medicationBoxes.id, boxId))
      .limit(1);
    if (!box) return null;

    const ownership = await getMedicationWithOwnership(box.medicationId);
    if (!ownership) return null;

    const now = new Date();
    const frozen = await freezeMedicationStock(box.medicationId, now);
    if (!frozen) return null;

    const liveTarget = frozen.boxes.find((b) => b.id === boxId);
    const unitsToRemove = liveTarget ? liveTarget.remainingUnits : box.remainingUnits;

    await db.delete(medicationBoxes).where(eq(medicationBoxes.id, boxId));

    const nextStockBase = Math.max(0, roundUnits(frozen.frozenStock - unitsToRemove));
    await db
      .update(medications)
      .set({
        stockBase: nextStockBase,
        referenceTimestamp: now,
      })
      .where(eq(medications.id, box.medicationId));

    return {
      deletedId: boxId,
      medicationId: box.medicationId,
      familyGroupId: ownership.familyGroupId,
    };
  } catch (error) {
    console.error('Failed to delete medication box:', error);
    throw new Error('No se pudo eliminar la caja.', { cause: error });
  }
}

export async function deleteMedication(medicationId: string) {
  try {
    const ownership = await getMedicationWithOwnership(medicationId);
    if (!ownership) return null;

    await db.delete(medications).where(eq(medications.id, medicationId));
    return { id: medicationId, familyGroupId: ownership.familyGroupId };
  } catch (error) {
    console.error('Failed to delete medication:', error);
    throw new Error('No se pudo eliminar el medicamento.', { cause: error });
  }
}

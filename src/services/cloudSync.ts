import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type { AccessEventType, CloudLogEntry, CloudPerson, StoredPerson } from '../types';
import { faceStore } from './faceStore';

export function makePersonDocId(name: string, cardNumber?: string): string {
  const cleanCard = (cardNumber || '').trim().replace(/\//g, '_');
  if (cleanCard) {
    return 'c_' + cleanCard;
  }
  return 'p_' + name.trim().replace(/\//g, '_');
}

function toMillis(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (
    val &&
    typeof val === 'object' &&
    'toMillis' in val &&
    typeof (val as { toMillis: () => number }).toMillis === 'function'
  ) {
    return (val as { toMillis: () => number }).toMillis();
  }
  if (typeof val === 'number') return val;
  return 0;
}

export function subscribePeople(
  user: User,
  onData: (people: CloudPerson[]) => void,
  onSyncError?: (message: string) => void
): Unsubscribe {
  const path = 'people';
  const q = query(collection(db, path), limit(500));

  return onSnapshot(
    q,
    async (snap) => {
      const rows: CloudPerson[] = [];
      const cloudNames = new Set<string>();

      for (const d of snap.docs) {
        const data = d.data();
        const name = typeof data.name === 'string' ? data.name : d.id;
        const cardNumber =
          typeof data.cardNumber === 'string' ? data.cardNumber : '';
        const embedding = Array.isArray(data.embedding)
          ? data.embedding.map(Number)
          : [];
        const photoDataUrl =
          typeof data.photoDataUrl === 'string' ? data.photoDataUrl : undefined;
        cloudNames.add(name.toLowerCase());
        rows.push({
          id: d.id,
          name,
          cardNumber,
          embedding,
          photoDataUrl,
          blocked: data.blocked === true,
          ownerId: typeof data.ownerId === 'string' ? data.ownerId : user.uid,
          updatedAt: toMillis(data.updatedAt),
        });
      }

      rows.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));

      // Initial one-time migration of local faces when connecting to cloud
      if (!snap.metadata.fromCache && !faceStore.isMigratedFor(user.uid)) {
        const localPeople = faceStore.all();
        const toMigrate = localPeople
          .filter((p) => !cloudNames.has(p.name.toLowerCase()))
          .slice(0, 20);
        faceStore.markMigratedFor(user.uid);
        if (toMigrate.length > 0) {
          for (const local of toMigrate) {
            await upsertPersonCloud(
              user,
              local.name,
              local.embedding,
              local.blocked,
              undefined,
              local.cardNumber,
              local.photoDataUrl
            );
          }
          return;
        }
      }

      faceStore.replaceAll(
        rows.map((r) => ({
          name: r.name,
          cardNumber: r.cardNumber,
          embedding: r.embedding,
          photoDataUrl: r.photoDataUrl,
          blocked: r.blocked,
          updatedAt: r.updatedAt,
        }))
      );
      onData(rows);
    },
    (error) => {
      if (onSyncError) {
        onSyncError(error.message);
      }
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function upsertPersonCloud(
  _user: User,
  name: string,
  embedding: number[],
  blocked: boolean,
  existingId?: string,
  cardNumber?: string,
  photoDataUrl?: string
): Promise<string> {
  const safeName = name.trim().slice(0, 120);
  if (!safeName) throw new Error('Nome invalido.');

  const personId = existingId || makePersonDocId(safeName, cardNumber);
  const path = `people/${personId}`;
  const ref = doc(db, 'people', personId);

  const payload: Record<string, unknown> = {
    name: safeName,
    embedding,
    blocked,
    updatedAt: Date.now(),
  };
  if (cardNumber !== undefined) {
    payload.cardNumber = cardNumber.trim().slice(0, 60);
  }
  if (photoDataUrl !== undefined) {
    payload.photoDataUrl = photoDataUrl;
  }

  try {
    await setDoc(ref, payload, { merge: true });
    return personId;
  } catch (error) {
    handleFirestoreError(
      error,
      existingId ? OperationType.UPDATE : OperationType.CREATE,
      path
    );
  }
}

export async function findPersonByCardCloud(
  cardNumber: string,
  cloudPeople: CloudPerson[]
): Promise<CloudPerson | null> {
  const clean = cardNumber.trim();
  if (!clean) return null;

  const localMatch = cloudPeople.find(
    (p) => p.cardNumber.trim().toLowerCase() === clean.toLowerCase()
  );
  if (localMatch) return localMatch;

  const path = 'people';
  try {
    const q = query(
      collection(db, path),
      where('cardNumber', '==', clean),
      limit(1)
    );
    const snap = await getDocs(q);
    if (snap.empty) return null;
    const d = snap.docs[0];
    const data = d.data();
    return {
      id: d.id,
      name: typeof data.name === 'string' ? data.name : d.id,
      cardNumber: typeof data.cardNumber === 'string' ? data.cardNumber : clean,
      embedding: Array.isArray(data.embedding) ? data.embedding.map(Number) : [],
      photoDataUrl:
        typeof data.photoDataUrl === 'string' ? data.photoDataUrl : undefined,
      blocked: data.blocked === true,
      ownerId: typeof data.ownerId === 'string' ? data.ownerId : '',
      updatedAt: toMillis(data.updatedAt),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function setPersonBlockedCloud(
  personId: string,
  blocked: boolean
): Promise<void> {
  const path = `people/${personId}`;
  try {
    await updateDoc(doc(db, 'people', personId), {
      blocked,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updatePersonDetailsCloud(
  personId: string,
  name: string,
  cardNumber: string
): Promise<void> {
  const safeName = name.trim().slice(0, 120);
  const safeCard = cardNumber.trim().slice(0, 60);
  if (!safeName) throw new Error('Nome invalido.');
  const path = `people/${personId}`;
  try {
    await updateDoc(doc(db, 'people', personId), {
      name: safeName,
      cardNumber: safeCard,
      updatedAt: Date.now(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function renamePersonCloud(
  personId: string,
  newName: string
): Promise<void> {
  const safeName = newName.trim().slice(0, 120);
  if (!safeName) throw new Error('Nome invalido.');
  const path = `people/${personId}`;
  try {
    await updateDoc(doc(db, 'people', personId), {
      name: safeName,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deletePersonCloud(personId: string): Promise<void> {
  const path = `people/${personId}`;
  try {
    await deleteDoc(doc(db, 'people', personId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function uploadLogCloud(
  _user: User,
  name: string,
  event: AccessEventType,
  tablet: string
): Promise<void> {
  const safeName = name.trim().slice(0, 120) || 'Desconhecido';
  const safeTablet = tablet.trim().slice(0, 80) || 'Entrada';
  const path = 'logs';
  try {
    await addDoc(collection(db, path), {
      time: Date.now(),
      name: safeName,
      event,
      tablet: safeTablet,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function fetchLogsCloud(
  user: User,
  startMs: number,
  endMs: number,
  maxLogs = 500
): Promise<CloudLogEntry[]> {
  const path = 'logs';
  try {
    const q = query(
      collection(db, path),
      where('time', '>=', startMs),
      where('time', '<=', endMs),
      orderBy('time', 'desc'),
      limit(maxLogs)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const x = d.data();
      const event: AccessEventType =
        x.event === 'BLOQUEADO' ? 'BLOQUEADO' : 'LIBERADO';
      return {
        id: d.id,
        name: typeof x.name === 'string' ? x.name : '',
        event,
        tablet: typeof x.tablet === 'string' ? x.tablet : '',
        time: typeof x.time === 'number' ? x.time : toMillis(x.createdAt),
        ownerId: typeof x.ownerId === 'string' ? x.ownerId : user.uid,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function purgeOldLogsCloud(
  _user: User,
  keepDays: number
): Promise<number> {
  const safeDays = Math.max(1, Math.floor(keepDays));
  const cutoff = Date.now() - safeDays * 86_400_000;
  const path = 'logs';
  let totalDeleted = 0;

  try {
    for (;;) {
      const q = query(
        collection(db, path),
        where('time', '<', cutoff),
        limit(400)
      );
      const snap = await getDocs(q);
      if (snap.empty) break;
      const batch = writeBatch(db);
      snap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      totalDeleted += snap.size;
    }
    return totalDeleted;
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function findPersonInCloud(
  cloudPeople: CloudPerson[],
  name: string,
  cardNumber?: string
): CloudPerson | undefined {
  if (cardNumber && cardNumber.trim()) {
    const byCard = cloudPeople.find(
      (p) => p.cardNumber.trim().toLowerCase() === cardNumber.trim().toLowerCase()
    );
    if (byCard) return byCard;
  }
  return cloudPeople.find(
    (p) => p.name.toLowerCase() === name.trim().toLowerCase()
  );
}

export type { StoredPerson };

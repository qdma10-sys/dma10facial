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
import type {
  AccessEventType,
  CloudLogEntry,
  CloudPerson,
  StoredPerson,
  TerminalInfo,
} from '../types';
import { accessLog } from './accessLog';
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

function docToCloudPerson(
  id: string,
  data: Record<string, unknown>,
  fallbackOwnerId = ''
): CloudPerson {
  return {
    id,
    name: typeof data.name === 'string' ? data.name : id,
    cardNumber: typeof data.cardNumber === 'string' ? data.cardNumber : '',
    embedding: Array.isArray(data.embedding) ? data.embedding.map(Number) : [],
    photoDataUrl:
      typeof data.photoDataUrl === 'string' && data.photoDataUrl.length > 0
        ? data.photoDataUrl
        : undefined,
    blocked: data.blocked === true,
    deleted: data.deleted === true,
    ownerId: typeof data.ownerId === 'string' ? data.ownerId : fallbackOwnerId,
    updatedAt: toMillis(data.updatedAt),
  };
}

export function subscribePeople(
  user: User,
  onData: (people: CloudPerson[]) => void,
  onSyncError?: (message: string) => void
): Unsubscribe {
  const path = 'people';
  const q = query(collection(db, path), limit(1000));

  return onSnapshot(
    q,
    (snap) => {
      const rows: CloudPerson[] = [];
      for (const d of snap.docs) {
        const person = docToCloudPerson(d.id, d.data(), user.uid);
        if (!person.deleted) {
          rows.push(person);
        }
      }
      rows.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
      let maxUpdated = 0;
      for (const p of rows) {
        if (p.updatedAt > maxUpdated) maxUpdated = p.updatedAt;
      }
      faceStore.replaceAll(
        rows.map((p) => ({
          name: p.name,
          cardNumber: p.cardNumber,
          embedding: p.embedding,
          photoDataUrl: p.photoDataUrl,
          blocked: p.blocked,
          updatedAt: p.updatedAt,
        }))
      );
      faceStore.setLastSyncAt(maxUpdated || Date.now());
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
    deleted: false,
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
    (p) =>
      !p.deleted && p.cardNumber.trim().toLowerCase() === clean.toLowerCase()
  );
  if (localMatch) return localMatch;

  const path = 'people';
  try {
    const q = query(
      collection(db, path),
      where('cardNumber', '==', clean),
      limit(5)
    );
    const snap = await getDocs(q);
    for (const d of snap.docs) {
      const person = docToCloudPerson(d.id, d.data());
      if (!person.deleted) {
        return person;
      }
    }
    return null;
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
      updatedAt: Date.now(),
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
      updatedAt: Date.now(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deletePersonCloud(personId: string): Promise<void> {
  const path = `people/${personId}`;
  try {
    await updateDoc(doc(db, 'people', personId), {
      deleted: true,
      embedding: [],
      photoDataUrl: '',
      updatedAt: Date.now(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function uploadLogCloud(
  _user: User,
  name: string,
  event: AccessEventType,
  tablet: string,
  time = Date.now()
): Promise<void> {
  const safeName = name.trim().slice(0, 120) || 'Desconhecido';
  const safeTablet = tablet.trim().slice(0, 80) || 'Catraca 01';
  const path = 'logs';
  try {
    await addDoc(collection(db, path), {
      time,
      name: safeName,
      event,
      tablet: safeTablet,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export interface KioskSyncSummary {
  uploadedPeople: number;
  uploadedLogs: number;
  downloadedUpdates: number;
  totalPeople: number;
}

export async function syncKioskWithCloud(
  user: User,
  tabletId: string,
  tabletName: string,
  fullSync = false
): Promise<KioskSyncSummary> {
  // 1. Upload any pending local registrations/photos captured on this kiosk
  const pendingPeople = faceStore.pendingUploads();
  let uploadedPeople = 0;
  const syncedNames: string[] = [];

  for (const person of pendingPeople) {
    let existingId: string | undefined;
    if (person.cardNumber) {
      const existing = await findPersonByCardCloud(person.cardNumber, []);
      existingId = existing?.id;
    }
    await upsertPersonCloud(
      user,
      person.name,
      person.embedding,
      person.blocked,
      existingId,
      person.cardNumber,
      person.photoDataUrl
    );
    syncedNames.push(person.name);
    uploadedPeople++;
  }
  faceStore.markSynced(syncedNames);

  // 2. Upload any offline queued access logs in batches
  const pendingLogs = accessLog.unsynced();
  let uploadedLogs = 0;
  if (pendingLogs.length > 0) {
    for (let i = 0; i < pendingLogs.length; i += 400) {
      const chunk = pendingLogs.slice(i, i + 400);
      const batch = writeBatch(db);
      for (const entry of chunk) {
        const ref = doc(collection(db, 'logs'));
        batch.set(ref, {
          time: entry.time,
          name: entry.name.trim().slice(0, 120) || 'Desconhecido',
          event: entry.event,
          tablet: entry.tablet.trim().slice(0, 80) || tabletName,
        });
      }
      await batch.commit();
      accessLog.markSynced(chunk.map((c) => c.time));
      uploadedLogs += chunk.length;
    }
  }

  // 3. Download people incrementally (or full download if local cache is empty)
  const localHasPeople = faceStore.all().length > 0;
  const lastSync = fullSync || !localHasPeople ? 0 : faceStore.lastSyncAt();
  let downloadedUpdates = 0;

  if (lastSync === 0) {
    const q = query(collection(db, 'people'), limit(1000));
    const snap = await getDocs(q);
    const allPeople: StoredPerson[] = [];
    let maxUpdated = 0;

    for (const d of snap.docs) {
      const p = docToCloudPerson(d.id, d.data(), user.uid);
      if (p.updatedAt > maxUpdated) maxUpdated = p.updatedAt;
      if (!p.deleted) {
        allPeople.push({
          name: p.name,
          cardNumber: p.cardNumber,
          embedding: p.embedding,
          photoDataUrl: p.photoDataUrl,
          blocked: p.blocked,
          updatedAt: p.updatedAt,
        });
      }
    }
    faceStore.replaceAll(allPeople);
    faceStore.setLastSyncAt(maxUpdated || Date.now());
    downloadedUpdates = allPeople.length;
  } else {
    const querySince = Math.max(0, lastSync - 300_000);
    const q = query(
      collection(db, 'people'),
      where('updatedAt', '>', querySince),
      limit(500)
    );
    const snap = await getDocs(q);
    const updates: StoredPerson[] = [];
    let maxUpdated = lastSync;

    for (const d of snap.docs) {
      const p = docToCloudPerson(d.id, d.data(), user.uid);
      if (p.updatedAt > maxUpdated) maxUpdated = p.updatedAt;
      updates.push({
        name: p.name,
        cardNumber: p.cardNumber,
        embedding: p.embedding,
        photoDataUrl: p.photoDataUrl,
        blocked: p.blocked,
        deleted: p.deleted,
        updatedAt: p.updatedAt,
      });
    }

    if (updates.length > 0) {
      faceStore.mergeIncremental(updates);
      faceStore.setLastSyncAt(maxUpdated);
      downloadedUpdates = updates.length;
    }
  }

  const totalPeople = faceStore.all().length;

  // 4. Register/update this turnstile terminal heartbeat (non-fatal if rules restrict terminals)
  const safeTabletId = tabletId.trim() || 'catraca_01';
  const safeTabletName = tabletName.trim().slice(0, 80) || 'Catraca 01';
  try {
    await setDoc(
      doc(db, 'terminals', safeTabletId),
      {
        name: safeTabletName,
        lastSyncAt: Date.now(),
        peopleCount: totalPeople,
      },
      { merge: true }
    );
  } catch (err) {
    console.warn('Aviso ao registrar terminal:', err);
  }

  return {
    uploadedPeople,
    uploadedLogs,
    downloadedUpdates,
    totalPeople,
  };
}

export interface FetchTerminalsResult {
  terminals: TerminalInfo[];
  fromLogsFallback: boolean;
}

export async function fetchTerminalsCloud(): Promise<FetchTerminalsResult> {
  const path = 'terminals';
  try {
    const q = query(collection(db, path), limit(50));
    const snap = await getDocs(q);
    const terminals = snap.docs
      .map((d) => {
        const x = d.data();
        return {
          id: d.id,
          name: typeof x.name === 'string' ? x.name : d.id,
          lastSyncAt: toMillis(x.lastSyncAt),
          peopleCount: typeof x.peopleCount === 'number' ? x.peopleCount : 0,
        };
      })
      .sort((a, b) => b.lastSyncAt - a.lastSyncAt);
    return { terminals, fromLogsFallback: false };
  } catch (err) {
    console.warn('Sem acesso direto a colecao terminals, usando fallback de logs:', err);
    try {
      const logsQ = query(
        collection(db, 'logs'),
        orderBy('time', 'desc'),
        limit(200)
      );
      const logsSnap = await getDocs(logsQ);
      const byTablet = new Map<string, TerminalInfo>();
      for (const d of logsSnap.docs) {
        const x = d.data();
        const tabletName =
          typeof x.tablet === 'string' && x.tablet.trim()
            ? x.tablet.trim()
            : 'Catraca 01';
        const time = typeof x.time === 'number' ? x.time : toMillis(x.createdAt);
        const existing = byTablet.get(tabletName);
        if (!existing) {
          byTablet.set(tabletName, {
            id: tabletName,
            name: tabletName,
            lastSyncAt: time,
            peopleCount: 1,
          });
        } else {
          existing.peopleCount += 1;
          if (time > existing.lastSyncAt) {
            existing.lastSyncAt = time;
          }
        }
      }
      return {
        terminals: Array.from(byTablet.values()).sort(
          (a, b) => b.lastSyncAt - a.lastSyncAt
        ),
        fromLogsFallback: true,
      };
    } catch {
      return { terminals: [], fromLogsFallback: true };
    }
  }
}

export async function deleteTerminalCloud(terminalId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'terminals', terminalId));
  } catch {
    throw new Error(
      'As regras do Firebase ainda nao permitem remover catracas diretamente.'
    );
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

export async function batchImportPeopleCloud(
  rows: Array<{ name: string; cardNumber: string; blocked: boolean }>,
  existingPeople: CloudPerson[]
): Promise<{ imported: number; updated: number }> {
  const existingByCard = new Map<string, CloudPerson>();
  for (const p of existingPeople) {
    if (!p.deleted && p.cardNumber.trim()) {
      existingByCard.set(p.cardNumber.trim().toLowerCase(), p);
    }
  }

  let imported = 0;
  let updated = 0;
  const now = Date.now();

  try {
    for (let i = 0; i < rows.length; i += 400) {
      const chunk = rows.slice(i, i + 400);
      const batch = writeBatch(db);

      for (const row of chunk) {
        const cleanName = row.name.trim().slice(0, 120);
        const cleanCard = row.cardNumber.trim().slice(0, 60);
        if (!cleanName || !cleanCard) continue;

        const existing = existingByCard.get(cleanCard.toLowerCase());
        const docId = existing?.id || makePersonDocId(cleanName, cleanCard);
        const ref = doc(db, 'people', docId);

        if (existing) {
          batch.set(
            ref,
            {
              name: cleanName,
              cardNumber: cleanCard,
              blocked: row.blocked,
              deleted: false,
              updatedAt: now,
            },
            { merge: true }
          );
          updated++;
        } else {
          batch.set(
            ref,
            {
              name: cleanName,
              cardNumber: cleanCard,
              embedding: [],
              blocked: row.blocked,
              deleted: false,
              updatedAt: now,
            },
            { merge: true }
          );
          imported++;
        }
      }

      await batch.commit();
    }

    return { imported, updated };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'people');
  }
}

export function findPersonInCloud(
  cloudPeople: CloudPerson[],
  name: string,
  cardNumber?: string
): CloudPerson | undefined {
  if (cardNumber && cardNumber.trim()) {
    const byCard = cloudPeople.find(
      (p) =>
        !p.deleted &&
        p.cardNumber.trim().toLowerCase() === cardNumber.trim().toLowerCase()
    );
    if (byCard) return byCard;
  }
  return cloudPeople.find(
    (p) => !p.deleted && p.name.toLowerCase() === name.trim().toLowerCase()
  );
}

export type { StoredPerson };


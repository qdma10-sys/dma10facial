import type { StoredPerson } from '../types';

const STORAGE_FACES_KEY = 'catraca_faces_data';
const STORAGE_PIN_KEY = 'catraca_admin_pin';
const STORAGE_TABLET_KEY = 'catraca_tablet_name';
const STORAGE_TABLET_NUM_KEY = 'catraca_tablet_number';
const STORAGE_TABLET_LOC_KEY = 'catraca_tablet_location';
const STORAGE_TABLET_LIST_KEY = 'catraca_tablet_list';
const STORAGE_TABLET_ID_KEY = 'catraca_tablet_id';
const STORAGE_LAST_SYNC_KEY = 'catraca_last_sync_at';
const STORAGE_MIGRATED_KEY = 'catraca_cloud_migrated';

type StoredMap = Record<string, StoredPerson>;

function readMap(): StoredMap {
  try {
    const raw = localStorage.getItem(STORAGE_FACES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, Partial<StoredPerson>>;
    const out: StoredMap = {};
    for (const [name, item] of Object.entries(parsed)) {
      if (item && item.deleted !== true) {
        out[name] = {
          name,
          cardNumber: typeof item.cardNumber === 'string' ? item.cardNumber : '',
          listName:
            typeof item.listName === 'string' && item.listName.trim()
              ? item.listName.trim()
              : 'Geral',
          embedding: Array.isArray(item.embedding)
            ? item.embedding.map(Number)
            : [],
          photoDataUrl:
            typeof item.photoDataUrl === 'string' ? item.photoDataUrl : undefined,
          blocked: item.blocked === true,
          updatedAt:
            typeof item.updatedAt === 'number' ? item.updatedAt : Date.now(),
          pendingSync: item.pendingSync === true,
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeMap(map: StoredMap): void {
  try {
    localStorage.setItem(STORAGE_FACES_KEY, JSON.stringify(map));
  } catch {
    // Quota protection: strip cached photos from already-synced records first
    try {
      const compact: StoredMap = {};
      for (const [key, val] of Object.entries(map)) {
        compact[key] = val.pendingSync
          ? val
          : { ...val, photoDataUrl: undefined };
      }
      localStorage.setItem(STORAGE_FACES_KEY, JSON.stringify(compact));
    } catch {
      // Ignore storage quota errors
    }
  }
}

export const faceStore = {
  all(): StoredPerson[] {
    return Object.values(readMap()).sort((a, b) =>
      a.name.localeCompare(b.name, 'pt-BR')
    );
  },

  allWithEmbeddings(): StoredPerson[] {
    return Object.values(readMap())
      .filter((p) => p.embedding.length > 0)
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  },

  pendingUploads(): StoredPerson[] {
    return Object.values(readMap()).filter((p) => p.pendingSync === true);
  },

  allMap(): StoredMap {
    return readMap();
  },

  names(): string[] {
    return Object.keys(readMap()).sort((a, b) =>
      a.localeCompare(b, 'pt-BR')
    );
  },

  exists(name: string): boolean {
    const trimmed = name.trim();
    const map = readMap();
    return Object.keys(map).some(
      (k) => k.toLowerCase() === trimmed.toLowerCase()
    );
  },

  findByCardNumber(cardNumber: string): StoredPerson | undefined {
    const clean = cardNumber.trim().toLowerCase();
    if (!clean) return undefined;
    return Object.values(readMap()).find(
      (p) => p.cardNumber.trim().toLowerCase() === clean
    );
  },

  save(
    name: string,
    embedding: number[],
    blocked?: boolean,
    cardNumber?: string,
    photoDataUrl?: string,
    pendingSync?: boolean,
    listName?: string
  ): void {
    const trimmed = name.trim().slice(0, 120);
    if (!trimmed) return;
    const map = readMap();
    const prev = map[trimmed];
    map[trimmed] = {
      name: trimmed,
      cardNumber:
        cardNumber !== undefined ? cardNumber.trim() : prev?.cardNumber ?? '',
      listName:
        listName !== undefined
          ? listName.trim() || 'Geral'
          : prev?.listName || 'Geral',
      embedding,
      photoDataUrl:
        photoDataUrl !== undefined ? photoDataUrl : prev?.photoDataUrl,
      blocked: blocked ?? prev?.blocked ?? false,
      updatedAt: Date.now(),
      pendingSync: pendingSync ?? prev?.pendingSync ?? false,
    };
    writeMap(map);
  },

  markSynced(names: string[]): void {
    if (names.length === 0) return;
    const set = new Set(names);
    const map = readMap();
    let changed = false;
    for (const key of Object.keys(map)) {
      if (set.has(key) && map[key].pendingSync) {
        map[key] = { ...map[key], pendingSync: false };
        changed = true;
      }
    }
    if (changed) writeMap(map);
  },

  remove(name: string): void {
    const map = readMap();
    delete map[name];
    writeMap(map);
  },

  rename(oldName: string, newName: string): boolean {
    const trimmed = newName.trim().slice(0, 120);
    if (!trimmed || trimmed === oldName) return false;
    const map = readMap();
    if (!map[oldName]) return false;
    if (
      Object.keys(map).some(
        (k) => k !== oldName && k.toLowerCase() === trimmed.toLowerCase()
      )
    ) {
      return false;
    }
    const entry = map[oldName];
    delete map[oldName];
    map[trimmed] = {
      ...entry,
      name: trimmed,
      updatedAt: Date.now(),
    };
    writeMap(map);
    return true;
  },

  isBlocked(name: string): boolean {
    return readMap()[name]?.blocked === true;
  },

  setBlocked(name: string, blocked: boolean): void {
    const map = readMap();
    if (!map[name]) return;
    map[name] = {
      ...map[name],
      blocked,
      updatedAt: Date.now(),
    };
    writeMap(map);
  },

  replaceAll(people: StoredPerson[]): void {
    const current = readMap();
    const map: StoredMap = {};
    for (const p of people) {
      if (p.deleted) continue;
      map[p.name] = {
        name: p.name,
        cardNumber: p.cardNumber || '',
        listName: p.listName?.trim() || 'Geral',
        embedding: p.embedding,
        photoDataUrl: p.photoDataUrl,
        blocked: p.blocked,
        updatedAt: p.updatedAt || Date.now(),
        pendingSync: false,
      };
    }
    // Preserve any local unsynced registrations that haven't been uploaded yet
    for (const local of Object.values(current)) {
      if (local.pendingSync) {
        const cloud = map[local.name];
        if (!cloud || local.updatedAt >= cloud.updatedAt) {
          map[local.name] = local;
        }
      }
    }
    writeMap(map);
  },

  mergeIncremental(updates: StoredPerson[]): void {
    if (updates.length === 0) return;
    const map = readMap();

    for (const p of updates) {
      // Remove any previous entry sharing the same cardNumber if renamed
      if (p.cardNumber) {
        const cardLower = p.cardNumber.trim().toLowerCase();
        for (const existingKey of Object.keys(map)) {
          if (
            existingKey !== p.name &&
            map[existingKey].cardNumber.trim().toLowerCase() === cardLower &&
            !map[existingKey].pendingSync
          ) {
            delete map[existingKey];
          }
        }
      }

      const existing = map[p.name];
      if (existing?.pendingSync && existing.updatedAt > p.updatedAt) {
        continue;
      }

      if (p.deleted) {
        delete map[p.name];
      } else {
        map[p.name] = {
          name: p.name,
          cardNumber: p.cardNumber || '',
          listName: p.listName?.trim() || 'Geral',
          embedding: p.embedding,
          photoDataUrl: p.photoDataUrl,
          blocked: p.blocked,
          updatedAt: p.updatedAt || Date.now(),
          pendingSync: false,
        };
      }
    }
    writeMap(map);
  },

  clear(): void {
    try {
      localStorage.removeItem(STORAGE_FACES_KEY);
      localStorage.removeItem(STORAGE_LAST_SYNC_KEY);
    } catch {
      // ignore
    }
  },

  pin(): string {
    try {
      return localStorage.getItem(STORAGE_PIN_KEY) || '1234';
    } catch {
      return '1234';
    }
  },

  setPin(newPin: string): void {
    try {
      localStorage.setItem(STORAGE_PIN_KEY, newPin);
    } catch {
      // ignore
    }
  },

  tabletName(): string {
    try {
      return localStorage.getItem(STORAGE_TABLET_KEY) || 'Catraca 01';
    } catch {
      return 'Catraca 01';
    }
  },

  setTabletName(name: string): void {
    try {
      const clean = name.trim().slice(0, 80) || 'Catraca 01';
      localStorage.setItem(STORAGE_TABLET_KEY, clean);
    } catch {
      // ignore
    }
  },

  tabletNumber(): string {
    try {
      return localStorage.getItem(STORAGE_TABLET_NUM_KEY) || '01';
    } catch {
      return '01';
    }
  },

  setTabletNumber(num: string): void {
    try {
      const clean = num.trim().slice(0, 20) || '01';
      localStorage.setItem(STORAGE_TABLET_NUM_KEY, clean);
    } catch {
      // ignore
    }
  },

  tabletLocation(): string {
    try {
      return localStorage.getItem(STORAGE_TABLET_LOC_KEY) || '';
    } catch {
      return '';
    }
  },

  setTabletLocation(loc: string): void {
    try {
      localStorage.setItem(STORAGE_TABLET_LOC_KEY, loc.trim().slice(0, 80));
    } catch {
      // ignore
    }
  },

  tabletListName(): string {
    try {
      return localStorage.getItem(STORAGE_TABLET_LIST_KEY) || 'Todas';
    } catch {
      return 'Todas';
    }
  },

  setTabletListName(listName: string): void {
    try {
      localStorage.setItem(
        STORAGE_TABLET_LIST_KEY,
        listName.trim().slice(0, 60) || 'Todas'
      );
    } catch {
      // ignore
    }
  },

  tabletId(): string {
    try {
      const existing = localStorage.getItem(STORAGE_TABLET_ID_KEY);
      if (existing) return existing;
      const generated = `catraca_${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-4)}`;
      localStorage.setItem(STORAGE_TABLET_ID_KEY, generated);
      return generated;
    } catch {
      return 'catraca_default';
    }
  },

  lastSyncAt(): number {
    try {
      const raw = localStorage.getItem(STORAGE_LAST_SYNC_KEY);
      const val = raw ? Number(raw) : 0;
      return Number.isFinite(val) ? val : 0;
    } catch {
      return 0;
    }
  },

  setLastSyncAt(ms: number): void {
    try {
      localStorage.setItem(STORAGE_LAST_SYNC_KEY, String(Math.max(0, ms)));
    } catch {
      // ignore
    }
  },

  isMigratedFor(uid: string): boolean {
    try {
      return localStorage.getItem(`${STORAGE_MIGRATED_KEY}_${uid}`) === '1';
    } catch {
      return false;
    }
  },

  markMigratedFor(uid: string): void {
    try {
      localStorage.setItem(`${STORAGE_MIGRATED_KEY}_${uid}`, '1');
    } catch {
      // ignore
    }
  },
};

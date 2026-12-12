import type { StoredPerson } from '../types';

const STORAGE_FACES_KEY = 'catraca_faces_data';
const STORAGE_PIN_KEY = 'catraca_admin_pin';
const STORAGE_TABLET_KEY = 'catraca_tablet_name';
const STORAGE_MIGRATED_KEY = 'catraca_cloud_migrated';

type StoredMap = Record<string, StoredPerson>;

function readMap(): StoredMap {
  try {
    const raw = localStorage.getItem(STORAGE_FACES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, Partial<StoredPerson>>;
    const out: StoredMap = {};
    for (const [name, item] of Object.entries(parsed)) {
      if (item) {
        out[name] = {
          name,
          cardNumber: typeof item.cardNumber === 'string' ? item.cardNumber : '',
          embedding: Array.isArray(item.embedding)
            ? item.embedding.map(Number)
            : [],
          photoDataUrl:
            typeof item.photoDataUrl === 'string' ? item.photoDataUrl : undefined,
          blocked: item.blocked === true,
          updatedAt:
            typeof item.updatedAt === 'number' ? item.updatedAt : Date.now(),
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
    // Ignore storage quota errors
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
    photoDataUrl?: string
  ): void {
    const trimmed = name.trim().slice(0, 120);
    if (!trimmed) return;
    const map = readMap();
    const prev = map[trimmed];
    map[trimmed] = {
      name: trimmed,
      cardNumber:
        cardNumber !== undefined ? cardNumber.trim() : prev?.cardNumber ?? '',
      embedding,
      photoDataUrl:
        photoDataUrl !== undefined ? photoDataUrl : prev?.photoDataUrl,
      blocked: blocked ?? prev?.blocked ?? false,
      updatedAt: Date.now(),
    };
    writeMap(map);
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
    const map: StoredMap = {};
    for (const p of people) {
      map[p.name] = {
        name: p.name,
        cardNumber: p.cardNumber || '',
        embedding: p.embedding,
        photoDataUrl: p.photoDataUrl,
        blocked: p.blocked,
        updatedAt: p.updatedAt || Date.now(),
      };
    }
    writeMap(map);
  },

  clear(): void {
    try {
      localStorage.removeItem(STORAGE_FACES_KEY);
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
      return localStorage.getItem(STORAGE_TABLET_KEY) || 'Entrada';
    } catch {
      return 'Entrada';
    }
  },

  setTabletName(name: string): void {
    try {
      const clean = name.trim().slice(0, 80) || 'Entrada';
      localStorage.setItem(STORAGE_TABLET_KEY, clean);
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

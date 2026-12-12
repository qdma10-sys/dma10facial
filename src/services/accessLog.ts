import type { AccessEventType, LocalLogEntry } from '../types';

const STORAGE_LOG_KEY = 'catraca_access_log';
const MAX_LOCAL_LOGS = 2000;

function readEntries(): LocalLogEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_LOG_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as Partial<LocalLogEntry>[];
    if (!Array.isArray(arr)) return [];
    return arr
      .filter(
        (e): e is LocalLogEntry =>
          typeof e.time === 'number' &&
          typeof e.name === 'string' &&
          (e.event === 'LIBERADO' || e.event === 'BLOQUEADO')
      )
      .map((e) => ({
        time: e.time,
        name: e.name,
        event: e.event,
        tablet: typeof e.tablet === 'string' ? e.tablet : 'Catraca 01',
        synced: e.synced !== false,
      }));
  } catch {
    return [];
  }
}

function writeEntries(list: LocalLogEntry[]): void {
  try {
    localStorage.setItem(
      STORAGE_LOG_KEY,
      JSON.stringify(list.slice(-MAX_LOCAL_LOGS))
    );
  } catch {
    // ignore storage quota errors
  }
}

export const accessLog = {
  add(
    name: string,
    event: AccessEventType,
    tablet: string,
    synced = false
  ): LocalLogEntry {
    const list = readEntries();
    const entry: LocalLogEntry = {
      time: Date.now(),
      name,
      event,
      tablet: tablet || 'Catraca 01',
      synced,
    };
    list.push(entry);
    writeEntries(list);
    return entry;
  },

  unsynced(): LocalLogEntry[] {
    return readEntries().filter((e) => e.synced === false);
  },

  markSynced(times: number[]): void {
    if (times.length === 0) return;
    const set = new Set(times);
    const updated = readEntries().map((e) =>
      set.has(e.time) ? { ...e, synced: true } : e
    );
    writeEntries(updated);
  },

  recent(limit = 100): LocalLogEntry[] {
    return readEntries().slice(-limit).reverse();
  },

  purge(days: number): void {
    const cutoff = Date.now() - days * 86_400_000;
    writeEntries(readEntries().filter((e) => e.time >= cutoff));
  },
};

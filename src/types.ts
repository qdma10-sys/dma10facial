export type AccessEventType = 'LIBERADO' | 'BLOQUEADO';

export interface StoredPerson {
  name: string;
  cardNumber: string;
  listName?: string;
  embedding: number[];
  photoDataUrl?: string;
  blocked: boolean;
  updatedAt: number;
  pendingSync?: boolean;
  deleted?: boolean;
}

export interface CloudPerson extends StoredPerson {
  id: string;
  ownerId: string;
}

export interface LocalLogEntry {
  time: number;
  name: string;
  event: AccessEventType;
  tablet: string;
  synced?: boolean;
}

export interface CloudLogEntry extends LocalLogEntry {
  id: string;
  ownerId: string;
}

export interface TerminalInfo {
  id: string;
  number: string;
  name: string;
  location: string;
  listName: string;
  lastSyncAt: number;
  peopleCount: number;
  source?: 'terminals' | 'people_cfg' | 'logs';
}

export type StatusTone = 'neutral' | 'green' | 'red' | 'blue';

export interface KioskStatus {
  text: string;
  tone: StatusTone;
}

export interface DetectedFaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
  ear?: number;
}

/**
 * Speicherung im Browser (localStorage). Alles bleibt auf diesem Gerät.
 * Jeder Zugriff ist abgesichert – in privaten Fenstern kann localStorage fehlen.
 */
import { emptyState, type SyncState } from '../core/plan.ts';
import type { LockedSecrets } from './lock.ts';

export interface Settings {
  choosyEmail: string;
  bmapUser: string;
  listId: string;
  days: number;
  remember: boolean;
  /** Stabile Passkey-Benutzer-ID, damit erneutes Einrichten keinen zweiten Passkey anlegt */
  lockUserId?: string;
}

/**
 * Was bei „merken“ gespeichert wird. Das Choosy-Passwort gehört NICHT dazu –
 * nur das Choosy-Sitzungs-Token (Firebase-Refresh-Token). Für Buy Me a Pie
 * gibt es kein Token, daher wird dort die PIN gespeichert.
 */
export interface Secrets {
  choosyRefreshToken: string;
  bmapPin: string;
}

const SETTINGS = 'c2b.settings';
const SECRETS = 'c2b.secrets';
const LOCKED = 'c2b.secrets.locked';
const STATE = (listId: string) => `c2b.state.${listId}`;

function read<T>(key: string): T | undefined {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch {
    return undefined;
  }
}

function write(key: string, value: unknown): void {
  try {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Speichern nicht möglich – App funktioniert trotzdem */
  }
}

export const loadSettings = (): Settings => ({
  choosyEmail: '',
  bmapUser: '',
  listId: '',
  days: 7,
  remember: false,
  ...read<Partial<Settings>>(SETTINGS),
});
export const saveSettings = (s: Settings) => write(SETTINGS, s);

/** Ungeschützt gespeicherte Anmeldung (ohne Gerätesperre). */
export function loadSecrets(): Secrets | undefined {
  const s = read<Partial<Secrets>>(SECRETS);
  return s?.choosyRefreshToken && s.bmapPin ? (s as Secrets) : undefined;
}

/** Mit Gerätesperre verschlüsselte Anmeldung. */
export function loadLocked(): LockedSecrets | undefined {
  const s = read<LockedSecrets>(LOCKED);
  return s?.v === 1 && s.credentialId && s.data ? s : undefined;
}

/**
 * Speichert die Anmeldung – entweder ungeschützt oder verschlüsselt, nie beides.
 * Ohne Argument wird jede gespeicherte Anmeldung gelöscht.
 */
export function storeLogin(login?: { plain: Secrets } | { locked: LockedSecrets }): void {
  write(SECRETS, login && 'plain' in login ? login.plain : undefined);
  write(LOCKED, login && 'locked' in login ? login.locked : undefined);
}

export function loadState(listId: string): SyncState {
  const s = read<SyncState>(STATE(listId));
  return s && s.version === 1 && s.listId === listId && s.tracked ? s : emptyState(listId);
}
export const saveState = (s: SyncState) => write(STATE(s.listId), s);

export function storageAvailable(): boolean {
  try {
    localStorage.setItem('c2b.probe', '1');
    localStorage.removeItem('c2b.probe');
    return true;
  } catch {
    return false;
  }
}

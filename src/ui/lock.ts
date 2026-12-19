/**
 * Optionale Gerätesperre für die gespeicherte Anmeldung.
 *
 * Funktionsweise (WebAuthn-Passkey mit PRF-Erweiterung):
 * - Beim Einrichten legt das Gerät einen Passkey an. Über die PRF-Erweiterung
 *   liefert der Passkey – nur nach Fingerabdruck, Gesicht oder Geräte-PIN –
 *   einen geheimen 32-Byte-Wert.
 * - Aus diesem Wert wird ein AES-Schlüssel abgeleitet (HKDF), mit dem die
 *   gespeicherte Anmeldung verschlüsselt wird (AES-GCM).
 * - Im Browser-Speicher liegt danach nur noch der verschlüsselte Inhalt.
 *   Der Schlüssel existiert nirgends dauerhaft; er entsteht beim Entsperren neu.
 */
import { AppError } from '../core/errors.ts';
import type { Secrets } from './storage.ts';

export interface LockedSecrets {
  v: 1;
  credentialId: string;
  salt: string;
  iv: string;
  data: string;
}

const RP_NAME = 'Choosy → Buy Me a Pie';
const HKDF_INFO = new TextEncoder().encode('choosy-to-bmap/secrets/v1');

// ------------------------------------------------------------------ Helfer

export function toB64(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function fromB64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const randomBytes = (n: number) => crypto.getRandomValues(new Uint8Array(n));

interface PrfOutputs {
  enabled?: boolean;
  results?: { first?: ArrayBuffer };
}

function prfOf(cred: PublicKeyCredential): PrfOutputs | undefined {
  return (cred.getClientExtensionResults() as { prf?: PrfOutputs }).prf;
}

function lockError(code: string, message: string, cause?: unknown): AppError {
  return new AppError(message, {
    service: 'app',
    code,
    step: 'Gerätesperre',
    cause: cause === undefined ? undefined : cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
  });
}

/** Übersetzt Browser-Fehler von WebAuthn in verständliche Meldungen. */
function mapWebAuthnError(e: unknown): AppError {
  if (e instanceof AppError) return e;
  const name = e instanceof DOMException ? e.name : '';
  if (name === 'NotAllowedError' || name === 'AbortError') {
    return lockError(
      'LOCK_CANCELLED',
      'Die Gerätesperre wurde abgebrochen oder nicht bestätigt. Bitte noch einmal versuchen.',
      e,
    );
  }
  if (name === 'SecurityError') {
    return lockError(
      'LOCK_WRONG_DOMAIN',
      'Die Gerätesperre passt nicht zu dieser Adresse (z. B. weil die App umgezogen ist). Bitte mit Passwort anmelden.',
      e,
    );
  }
  if (name === 'InvalidStateError') {
    return lockError('LOCK_EXISTS', 'Auf diesem Gerät gibt es schon einen passenden Passkey. Bitte noch einmal versuchen.', e);
  }
  return lockError('LOCK_FAILED', 'Die Gerätesperre hat nicht funktioniert.', e);
}

const UNSUPPORTED = () =>
  lockError(
    'LOCK_UNSUPPORTED',
    'Dieses Gerät oder dieser Browser unterstützt die Sperre leider nicht (fehlende PRF-Unterstützung für Passkeys).',
  );

async function deriveKey(prf: ArrayBuffer): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', prf, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: HKDF_INFO },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function evaluatePrf(credentialId: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> {
  let cred: PublicKeyCredential;
  try {
    cred = (await navigator.credentials.get({
      publicKey: {
        challenge: randomBytes(32),
        allowCredentials: [{ type: 'public-key', id: credentialId }],
        userVerification: 'required',
        timeout: 120_000,
        extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential;
  } catch (e) {
    throw mapWebAuthnError(e);
  }
  const out = prfOf(cred)?.results?.first;
  if (!out) throw UNSUPPORTED();
  return out;
}

// ------------------------------------------------------------------ API

/** Grobe Vorprüfung, ob die Sperre auf diesem Gerät angeboten werden soll. */
export async function lockSupported(): Promise<boolean> {
  try {
    if (!window.isSecureContext || !window.PublicKeyCredential) return false;
    const pkc = PublicKeyCredential as unknown as {
      getClientCapabilities?: () => Promise<Record<string, boolean | undefined>>;
    };
    if (pkc.getClientCapabilities) {
      const caps = await pkc.getClientCapabilities();
      if (caps['extension:prf'] === false) return false;
    }
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

/**
 * Richtet die Sperre ein und gibt die verschlüsselte Anmeldung zurück.
 * Muss direkt aus einem Klick heraus aufgerufen werden (Browser-Vorgabe).
 */
export async function createLock(secrets: Secrets, userId: Uint8Array<ArrayBuffer>, userName: string): Promise<LockedSecrets> {
  const salt = randomBytes(32);
  let cred: PublicKeyCredential;
  try {
    cred = (await navigator.credentials.create({
      publicKey: {
        rp: { name: RP_NAME },
        user: { id: userId, name: userName, displayName: userName },
        challenge: randomBytes(32),
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          residentKey: 'preferred',
          userVerification: 'required',
        },
        timeout: 120_000,
        extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential;
  } catch (e) {
    throw mapWebAuthnError(e);
  }

  const prf = prfOf(cred);
  if (!prf?.enabled && !prf?.results?.first) throw UNSUPPORTED();
  const credentialId = new Uint8Array(cred.rawId);
  // Manche Browser liefern den PRF-Wert erst beim ersten Anmelden → zweite Bestätigung
  const secret = prf.results?.first ?? (await evaluatePrf(credentialId, salt));

  const iv = randomBytes(12);
  const key = await deriveKey(secret);
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(secrets)));
  return { v: 1, credentialId: toB64(credentialId), salt: toB64(salt), iv: toB64(iv), data: toB64(new Uint8Array(data)) };
}

/** Entsperrt per Fingerabdruck/Gesicht/Geräte-PIN und entschlüsselt die Anmeldung. */
export async function unlock(locked: LockedSecrets): Promise<Secrets> {
  const secret = await evaluatePrf(fromB64(locked.credentialId), fromB64(locked.salt));
  const key = await deriveKey(secret);
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(locked.iv) }, key, fromB64(locked.data));
  } catch (e) {
    throw lockError(
      'LOCK_DECRYPT_FAILED',
      'Die gespeicherte Anmeldung ließ sich nicht entschlüsseln (anderer Passkey?). Bitte mit Passwort anmelden.',
      e,
    );
  }
  const s = JSON.parse(new TextDecoder().decode(plain)) as Partial<Secrets>;
  if (!s.choosyRefreshToken || !s.bmapPin) {
    throw lockError('LOCK_DECRYPT_FAILED', 'Die gespeicherte Anmeldung ist unvollständig. Bitte mit Passwort anmelden.');
  }
  return s as Secrets;
}

/**
 * Client für die inoffizielle Choosy-API (https://api.choosy-app.com).
 * Ermittelt aus der Android-App de.choosy.app 3.10.9.
 *
 * - Anmeldung über Firebase Auth (E-Mail/Passwort) → ID-Token als Bearer
 * - GET  /v5/groceries          → offene Einkäufe ("shopping trips") + Artikel
 * - PUT  /v3.1/products/sync    → Produktnamen zu product_ids
 */
import { AppError, snippet } from './errors.ts';
import { requestJson } from './http.ts';

/** Öffentlicher Firebase-Web-Key der Choosy-App (steht in der APK). */
export const FIREBASE_API_KEY = 'AIzaSyDclyQbXk5CI9pBKEBn1n9LrBj58oxeKzs';
const API = 'https://api.choosy-app.com';

export interface ChoosyAmount {
  value: number;
  unit: { code: string };
}

export interface ShoppingTrip {
  id: string;
  name: string | null;
  custom_name: string | null;
  status: string;
  shopping_date: string | null;
  finished_at: string | null;
  retailer?: { id: string; name: string } | null;
}

export interface GroceryItem {
  id: string;
  shopping_trip_id: string | null;
  product_id: string | null;
  custom_name: string | null;
  shopping_amount: ChoosyAmount | null;
  deleted_at: string | null;
  shopped_at: string | null;
}

export interface Product {
  id: string;
  name_de: string;
  category?: string | null;
}

export interface Groceries {
  trips: ShoppingTrip[];
  items: GroceryItem[];
}

const LOGIN_STEP = 'Choosy: Anmeldung';
const WRONG_CREDENTIALS =
  'E-Mail oder Passwort für Choosy ist falsch. Hinweis: Wer sich bei Choosy nur über Google oder Apple anmeldet, hat kein Passwort – dann funktioniert diese App (noch) nicht.';

const FIREBASE_ERRORS: Record<string, [code: string, message: string]> = {
  INVALID_LOGIN_CREDENTIALS: ['CHOOSY_LOGIN_INVALID', WRONG_CREDENTIALS],
  EMAIL_NOT_FOUND: ['CHOOSY_LOGIN_INVALID', WRONG_CREDENTIALS],
  INVALID_PASSWORD: ['CHOOSY_LOGIN_INVALID', WRONG_CREDENTIALS],
  INVALID_EMAIL: ['CHOOSY_LOGIN_INVALID_EMAIL', 'Die Choosy-E-Mail-Adresse ist ungültig.'],
  USER_DISABLED: ['CHOOSY_LOGIN_DISABLED', 'Dieses Choosy-Konto ist gesperrt.'],
  TOO_MANY_ATTEMPTS_TRY_LATER: [
    'CHOOSY_LOGIN_RATE_LIMIT',
    'Zu viele Anmeldeversuche bei Choosy. Bitte einige Minuten warten.',
  ],
  PASSWORD_LOGIN_DISABLED: [
    'CHOOSY_LOGIN_UNSUPPORTED',
    'Choosy erlaubt die Anmeldung mit Passwort gerade nicht. Bitte den Fehlerbericht weitergeben.',
  ],
  OPERATION_NOT_ALLOWED: [
    'CHOOSY_LOGIN_UNSUPPORTED',
    'Choosy erlaubt die Anmeldung mit Passwort gerade nicht. Bitte den Fehlerbericht weitergeben.',
  ],
};

function schemaError(step: string, what: string, body: unknown): AppError {
  return new AppError(
    `Choosy hat Daten in einem unerwarteten Format geliefert (${what}). Vermutlich hat Choosy seine API geändert – bitte den Fehlerbericht weitergeben.`,
    { service: 'choosy', code: 'CHOOSY_SCHEMA', step, response: snippet(body) },
  );
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;

const SESSION_STEP = 'Choosy: Anmeldung erneuern';

/** Fehler, die bedeuten: gespeicherte Anmeldung ist nicht mehr gültig. */
const SESSION_INVALID = new Set([
  'TOKEN_EXPIRED',
  'INVALID_REFRESH_TOKEN',
  'USER_NOT_FOUND',
  'USER_DISABLED',
  'INVALID_GRANT_TYPE',
  'MISSING_REFRESH_TOKEN',
]);

function firebaseMessage(body: unknown): string {
  const raw = isObj(body) && isObj(body.error) ? String(body.error.message ?? '') : '';
  return raw;
}

export class ChoosyClient {
  private idToken: string;
  private expiresAt: number;
  /**
   * Langlebiges Firebase-Refresh-Token. Wird statt des Passworts gespeichert;
   * es wird ungültig, sobald das Choosy-Passwort geändert wird.
   */
  readonly refreshToken: string;

  private constructor(idToken: string, refreshToken: string, expiresInSec: number) {
    this.idToken = idToken;
    this.refreshToken = refreshToken;
    this.expiresAt = Date.now() + expiresInSec * 1000;
  }

  static async login(email: string, password: string): Promise<ChoosyClient> {
    if (!email.trim() || !password) {
      throw new AppError('Bitte E-Mail und Passwort für Choosy eingeben.', {
        service: 'choosy',
        code: 'CHOOSY_LOGIN_MISSING',
        step: LOGIN_STEP,
      });
    }
    const data = await requestJson<unknown>({
      service: 'firebase',
      step: LOGIN_STEP,
      method: 'POST',
      url: `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${FIREBASE_API_KEY}`,
      body: { email: email.trim(), password, returnSecureToken: true },
      mapError: (status, body) => {
        const raw = firebaseMessage(body);
        const known = FIREBASE_ERRORS[raw.split(/[\s:]/)[0]];
        if (!known) return undefined;
        return new AppError(known[1], {
          service: 'firebase',
          code: known[0],
          step: LOGIN_STEP,
          httpStatus: status,
          response: raw,
        });
      },
    });
    if (!isObj(data) || typeof data.idToken !== 'string' || typeof data.refreshToken !== 'string') {
      throw schemaError(LOGIN_STEP, 'kein Anmelde-Token', data);
    }
    return new ChoosyClient(data.idToken, data.refreshToken, Number(data.expiresIn) || 3600);
  }

  /** Anmeldung mit gespeichertem Refresh-Token (ohne Passwort). */
  static async resume(refreshToken: string): Promise<ChoosyClient> {
    const { idToken, refreshToken: next, expiresIn } = await ChoosyClient.refresh(refreshToken);
    return new ChoosyClient(idToken, next, expiresIn);
  }

  private static async refresh(refreshToken: string) {
    const data = await requestJson<unknown>({
      service: 'firebase',
      step: SESSION_STEP,
      method: 'POST',
      url: `https://securetoken.googleapis.com/v1/token?key=${FIREBASE_API_KEY}`,
      body: { grant_type: 'refresh_token', refresh_token: refreshToken },
      mapError: (status, body) => {
        const raw = firebaseMessage(body);
        if (!SESSION_INVALID.has(raw.split(/[\s:]/)[0])) return undefined;
        return new AppError(
          'Die gespeicherte Choosy-Anmeldung ist nicht mehr gültig (z. B. weil das Passwort geändert wurde). Bitte neu anmelden.',
          { service: 'firebase', code: 'CHOOSY_SESSION_EXPIRED', step: SESSION_STEP, httpStatus: status, response: raw },
        );
      },
    });
    if (!isObj(data) || typeof data.id_token !== 'string' || typeof data.refresh_token !== 'string') {
      throw schemaError(SESSION_STEP, 'kein Token', data);
    }
    return { idToken: data.id_token, refreshToken: data.refresh_token, expiresIn: Number(data.expires_in) || 3600 };
  }

  /** Erneuert das kurzlebige ID-Token (1 h), kurz bevor es abläuft. */
  private async token(): Promise<string> {
    if (Date.now() > this.expiresAt - 120_000) {
      const r = await ChoosyClient.refresh(this.refreshToken);
      this.idToken = r.idToken;
      this.expiresAt = Date.now() + r.expiresIn * 1000;
    }
    return this.idToken;
  }

  private async request<T>(step: string, method: string, path: string, body?: unknown): Promise<T> {
    return requestJson<T>({
      service: 'choosy',
      step,
      method,
      url: API + path,
      body,
      headers: { Authorization: `Bearer ${await this.token()}` },
    });
  }

  async groceries(): Promise<Groceries> {
    const step = 'Choosy: Einkaufslisten laden';
    const data = await this.request<unknown>(step, 'GET', '/v5/groceries');
    if (!isObj(data) || !Array.isArray(data.shopping_trips) || !Array.isArray(data.grocery_items)) {
      throw schemaError(step, 'shopping_trips/grocery_items fehlen', data);
    }
    const trips = data.shopping_trips as ShoppingTrip[];
    const items = data.grocery_items as GroceryItem[];
    if (trips.some((t) => typeof t?.id !== 'string') || items.some((i) => typeof i?.id !== 'string')) {
      throw schemaError(step, 'Einträge ohne id', data);
    }
    return { trips, items };
  }

  /** Lädt Produktdetails. Unbekannte IDs fehlen einfach in der Map. */
  async products(ids: Iterable<string>): Promise<Map<string, Product>> {
    const step = 'Choosy: Artikelnamen laden';
    const unique = [...new Set(ids)].sort();
    const result = new Map<string, Product>();
    for (let i = 0; i < unique.length; i += 100) {
      const chunk = unique.slice(i, i + 100);
      // Achtung: Der Key muss exakt "product_ids" heißen. Bei anderen Keys
      // antwortet der Server trotzdem mit 200 – aber mit dem Gesamtkatalog.
      const data = await this.request<unknown>(step, 'PUT', '/v3.1/products/sync', { product_ids: chunk });
      if (!isObj(data) || !Array.isArray(data.items)) {
        throw schemaError(step, 'items fehlt', data);
      }
      for (const entry of data.items) {
        const p = isObj(entry) ? entry.product : undefined;
        if (isObj(p) && typeof p.id === 'string' && typeof p.name_de === 'string') {
          result.set(p.id, { id: p.id, name_de: p.name_de, category: (p.category as string) ?? null });
        }
      }
    }
    return result;
  }
}

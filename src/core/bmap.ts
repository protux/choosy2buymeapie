/**
 * Client für die inoffizielle Buy-Me-a-Pie-API (https://api.buymeapie.com),
 * dieselbe, die auch die Web-App app.buymeapie.com verwendet.
 *
 * Anmeldung: HTTP Basic mit Login und PIN.
 */
import { AppError, snippet } from './errors.ts';
import { requestJson } from './http.ts';

const API = 'https://api.buymeapie.com';

export interface BmapList {
  id: string;
  name: string;
  items_purchased?: number;
  items_not_purchased?: number;
}

export interface BmapItem {
  id: string;
  title: string;
  amount: string;
  is_purchased: boolean;
  /** Gelöschte Artikel bleiben serverseitig mit deleted=true erhalten. */
  deleted?: boolean;
}

export interface BmapItemPatch {
  title?: string;
  amount?: string;
  is_purchased?: boolean;
}

function base64Utf8(s: string): string {
  let bin = '';
  for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b);
  return btoa(bin);
}

function schemaError(step: string, what: string, body: unknown): AppError {
  return new AppError(
    `Buy Me a Pie hat Daten in einem unerwarteten Format geliefert (${what}). Bitte den Fehlerbericht weitergeben.`,
    { service: 'bmap', code: 'BMAP_SCHEMA', step, response: snippet(body) },
  );
}

const isItem = (x: unknown): x is BmapItem =>
  typeof x === 'object' && x !== null && typeof (x as BmapItem).id === 'string';

export class BmapClient {
  private readonly auth: string;

  private constructor(auth: string) {
    this.auth = auth;
  }

  static async login(username: string, pin: string): Promise<BmapClient> {
    const step = 'Buy Me a Pie: Anmeldung';
    if (!username.trim() || !pin.trim()) {
      throw new AppError('Bitte Login und PIN für Buy Me a Pie eingeben.', {
        service: 'bmap',
        code: 'BMAP_LOGIN_MISSING',
        step,
      });
    }
    const client = new BmapClient(`Basic ${base64Utf8(`${username.trim()}:${pin.trim()}`)}`);
    await client.request(step, 'GET', '/bauth', undefined, (status) =>
      status === 401 || status === 403
        ? new AppError('Login oder PIN für Buy Me a Pie ist falsch.', {
            service: 'bmap',
            code: 'BMAP_LOGIN_INVALID',
            step,
            httpStatus: status,
          })
        : undefined,
    );
    return client;
  }

  private request<T>(
    step: string,
    method: string,
    path: string,
    body?: unknown,
    mapError?: (status: number, body: unknown) => AppError | undefined,
  ): Promise<T> {
    return requestJson<T>({
      service: 'bmap',
      step,
      method,
      url: API + path,
      body,
      headers: { Authorization: this.auth },
      mapError,
    });
  }

  async lists(): Promise<BmapList[]> {
    const step = 'Buy Me a Pie: Listen laden';
    const data = await this.request<unknown>(step, 'GET', '/lists');
    if (!Array.isArray(data) || !data.every((l) => typeof l?.id === 'string')) {
      throw schemaError(step, 'keine Liste', data);
    }
    return data as BmapList[];
  }

  /** Alle Artikel inklusive gelöschter (deleted=true). */
  async items(listId: string): Promise<BmapItem[]> {
    const step = 'Buy Me a Pie: Artikel laden';
    const data = await this.request<unknown>(step, 'GET', `/lists/${encodeURIComponent(listId)}/items`);
    if (!Array.isArray(data) || !data.every(isItem)) {
      throw schemaError(step, 'keine Artikelliste', data);
    }
    return data.map((i) => ({ ...i, amount: i.amount ?? '', is_purchased: Boolean(i.is_purchased) }));
  }

  async addItem(listId: string, title: string, amount: string): Promise<BmapItem> {
    const step = `Buy Me a Pie: „${title}“ hinzufügen`;
    const data = await this.request<unknown>(step, 'POST', `/lists/${encodeURIComponent(listId)}/items`, {
      title,
      amount,
      is_purchased: false,
    });
    if (!isItem(data)) throw schemaError(step, 'Artikel ohne id', data);
    return data;
  }

  async updateItem(listId: string, itemId: string, patch: BmapItemPatch): Promise<BmapItem> {
    const step = `Buy Me a Pie: „${patch.title ?? itemId}“ ändern`;
    const data = await this.request<unknown>(
      step,
      'PUT',
      `/lists/${encodeURIComponent(listId)}/items/${encodeURIComponent(itemId)}`,
      patch,
    );
    if (!isItem(data)) throw schemaError(step, 'Artikel ohne id', data);
    return data;
  }

  async deleteItem(listId: string, itemId: string, title?: string): Promise<void> {
    const step = `Buy Me a Pie: „${title ?? itemId}“ entfernen`;
    await this.request<unknown>(
      step,
      'DELETE',
      `/lists/${encodeURIComponent(listId)}/items/${encodeURIComponent(itemId)}`,
    );
  }
}

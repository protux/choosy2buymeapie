import { AppError, SERVICE_NAMES, snippet, type Service } from './errors.ts';

export interface RequestOptions {
  service: Service;
  /** Lesbarer Schritt für Fehlermeldungen */
  step: string;
  method?: string;
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  /**
   * Eigene Behandlung bestimmter Fehlerantworten. Gibt einen AppError zurück
   * oder undefined, dann greift die Standardbehandlung.
   */
  mapError?: (status: number, body: unknown) => AppError | undefined;
}

/** Entfernt Schlüssel aus URLs, bevor sie in Fehlerberichten landen. */
export function redactUrl(url: string): string {
  return url.replace(/([?&]key=)[^&]+/, '$1…');
}

const prefix = (s: Service) => s.toUpperCase();

export async function requestJson<T>(o: RequestOptions): Promise<T> {
  const method = o.method ?? 'GET';
  const endpoint = `${method} ${redactUrl(o.url)}`;
  const name = SERVICE_NAMES[o.service];
  const base = { service: o.service, step: o.step, endpoint };

  const headers: Record<string, string> = { Accept: 'application/json', ...o.headers };
  if (o.body !== undefined) headers['Content-Type'] = 'application/json';

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), o.timeoutMs ?? 30_000);
  let res: Response;
  let text: string;
  try {
    res = await fetch(o.url, {
      method,
      headers,
      body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
      signal: ctrl.signal,
    });
    text = await res.text();
  } catch (e) {
    if (ctrl.signal.aborted) {
      throw new AppError(`${name} antwortet nicht (Zeitüberschreitung). Bitte später noch einmal versuchen.`, {
        ...base,
        code: `${prefix(o.service)}_TIMEOUT`,
      });
    }
    throw new AppError(`Keine Verbindung zu ${name}. Bitte Internetverbindung prüfen.`, {
      ...base,
      code: `${prefix(o.service)}_NETWORK`,
      cause: String(e),
    });
  } finally {
    clearTimeout(timer);
  }

  let body: unknown;
  let isJson = false;
  if (text) {
    try {
      body = JSON.parse(text);
      isJson = true;
    } catch {
      body = text;
    }
  }

  if (!res.ok) {
    const custom = o.mapError?.(res.status, body);
    if (custom) throw custom;
    throw httpError(o.service, res.status, body, base);
  }
  if (text && !isJson) {
    throw new AppError(`${name} hat eine unerwartete Antwort geschickt (kein JSON).`, {
      ...base,
      code: `${prefix(o.service)}_INVALID_RESPONSE`,
      httpStatus: res.status,
      response: snippet(body),
    });
  }
  return body as T;
}

function httpError(
  service: Service,
  status: number,
  body: unknown,
  base: { service: Service; step: string; endpoint: string },
): AppError {
  const name = SERVICE_NAMES[service];
  const details = { ...base, httpStatus: status, response: snippet(body), code: `${prefix(service)}_HTTP_${status}` };
  if (status === 401 || status === 403) {
    return new AppError(`${name} hat die Anmeldung abgelehnt (HTTP ${status}). Bitte Zugangsdaten prüfen.`, {
      ...details,
      code: `${prefix(service)}_UNAUTHORIZED`,
    });
  }
  if (status === 404) {
    return new AppError(
      `${name}: Schnittstelle nicht gefunden (HTTP 404). Vermutlich hat ${name} etwas geändert – bitte den Fehlerbericht weitergeben.`,
      { ...details, code: `${prefix(service)}_NOT_FOUND` },
    );
  }
  if (status === 429) {
    return new AppError(`Zu viele Anfragen an ${name}. Bitte ein paar Minuten warten.`, {
      ...details,
      code: `${prefix(service)}_RATE_LIMIT`,
    });
  }
  if (status >= 500) {
    return new AppError(
      `${name} hat einen Serverfehler gemeldet (HTTP ${status}). Meist hilft es, es in ein paar Minuten noch einmal zu versuchen.`,
      details,
    );
  }
  return new AppError(`${name} hat die Anfrage abgelehnt (HTTP ${status}).`, details);
}

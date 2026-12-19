/**
 * Einheitliche Fehler mit verständlichem Text für Nutzer und technischen
 * Details für den Fehlerbericht.
 *
 * Fehlercodes sind stabil und haben die Form DIENST_GRUND, z. B.
 * CHOOSY_LOGIN_INVALID oder BMAP_HTTP_500. Siehe README für die Liste.
 */

export type Service = 'choosy' | 'firebase' | 'bmap' | 'app';

export const SERVICE_NAMES: Record<Service, string> = {
  choosy: 'Choosy',
  firebase: 'Choosy-Anmeldung',
  bmap: 'Buy Me a Pie',
  app: 'App',
};

export interface ErrorDetails {
  service: Service;
  /** Stabiler, maschinenlesbarer Code, z. B. CHOOSY_SCHEMA */
  code: string;
  /** In welchem Schritt der Fehler auftrat, z. B. "Choosy: Einkaufslisten laden" */
  step?: string;
  /** Methode und URL ohne Geheimnisse */
  endpoint?: string;
  httpStatus?: number;
  /** Gekürzte Serverantwort */
  response?: string;
  /** Ursprüngliche technische Fehlermeldung */
  cause?: string;
}

export class AppError extends Error {
  readonly userMessage: string;
  readonly details: ErrorDetails;

  constructor(userMessage: string, details: ErrorDetails) {
    super(`[${details.code}] ${userMessage}`);
    this.name = 'AppError';
    this.userMessage = userMessage;
    this.details = details;
  }

  /** Kopie mit ergänztem Text bzw. Schritt (Fehler sind sonst unveränderlich). */
  with(extra: { prefix?: string; suffix?: string; step?: string }): AppError {
    const msg = [extra.prefix, this.userMessage, extra.suffix].filter(Boolean).join(' ');
    return new AppError(msg, { ...this.details, step: extra.step ?? this.details.step });
  }
}

export function toAppError(e: unknown, step: string): AppError {
  if (e instanceof AppError) return e;
  const cause = e instanceof Error ? `${e.name}: ${e.message}\n${e.stack ?? ''}` : String(e);
  return new AppError('Unerwarteter Fehler in der App.', {
    service: 'app',
    code: 'APP_UNEXPECTED',
    step,
    cause: cause.slice(0, 2000),
  });
}

/** Kürzt eine Serverantwort für den Fehlerbericht. */
export function snippet(body: unknown, max = 600): string | undefined {
  if (body === undefined || body === null || body === '') return undefined;
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return text.length > max ? `${text.slice(0, max)}… (${text.length} Zeichen)` : text;
}

/**
 * Fehlerbericht als JSON-Text zum Kopieren. Enthält keine Zugangsdaten
 * oder Tokens (die stehen nie in ErrorDetails).
 */
export function buildErrorReport(err: AppError, extra: Record<string, unknown> = {}): string {
  return JSON.stringify(
    {
      app: 'choosy-to-bmap',
      ...extra,
      time: new Date().toISOString(),
      message: err.userMessage,
      ...err.details,
    },
    null,
    2,
  );
}

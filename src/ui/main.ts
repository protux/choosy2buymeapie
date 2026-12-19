import './style.css';
import { BmapClient, type BmapItem, type BmapList } from '../core/bmap.ts';
import { ChoosyClient, type ShoppingTrip } from '../core/choosy.ts';
import { AppError, buildErrorReport, toAppError } from '../core/errors.ts';
import {
  isChange,
  isOpenTrip,
  isPendingGrocery,
  selectDefaultTrips,
  todayLocal,
  type Action,
  type SkipReason,
} from '../core/plan.ts';
import { applyActions, buildPreview, loadChoosy, type ChoosySnapshot, type Preview } from '../core/sync.ts';
import { createLock, fromB64, lockSupported, randomBytes, toB64, unlock } from './lock.ts';
import {
  loadLocked,
  loadSecrets,
  loadSettings,
  loadState,
  saveSettings,
  saveState,
  storageAvailable,
  storeLogin,
  type Secrets,
  type Settings,
} from './storage.ts';

declare const __APP_VERSION__: string;
const VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev';

// ------------------------------------------------------------------ DOM-Helfer

type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown> & { class?: string; on?: Record<string, (e: Event) => void> };

/** Erzeugt Elemente. Texte werden immer als Text eingefügt (kein innerHTML). */
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'on') for (const [ev, fn] of Object.entries(v as Record<string, (e: Event) => void>)) el.addEventListener(ev, fn);
    else if (k === 'class') el.className = String(v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v !== undefined && v !== null) {
      if (k in el && k !== 'list') (el as unknown as Record<string, unknown>)[k] = v;
      else el.setAttribute(k, String(v));
    }
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

// ------------------------------------------------------------------ Zustand

interface Session {
  choosy: ChoosyClient;
  bmap: BmapClient;
  lists: BmapList[];
  snapshot: ChoosySnapshot;
  selected: Set<string>;
  bmapItems?: BmapItem[];
  preview?: Preview;
}

const settings: Settings = loadSettings();
let session: Session | undefined;
let busy = '';
let error: { err: AppError; report: string } | undefined;
let notice = '';
/** Eingetippte Geheimnisse bis zum erfolgreichen Login (nur im Speicher). */
const draft = { password: '', pin: '' };
/** Anmeldung der laufenden Sitzung (nur im Speicher) – für Sperre ein/aus. */
let currentLogin: Secrets | undefined;
/** Ob dieses Gerät die Gerätesperre (Passkey mit PRF) anbieten kann. */
let lockAvailable = false;
/** Trotz gesperrter Anmeldung das Passwort-Formular zeigen. */
let showPasswordLogin = false;

const root = document.getElementById('app')!;

function setError(e: unknown, step: string) {
  const err = toAppError(e, step);
  console.error(err, err.details);
  error = {
    err,
    report: buildErrorReport(err, {
      version: VERSION,
      client: 'web',
      userAgent: navigator.userAgent,
    }),
  };
}

async function run(label: string, step: string, fn: () => Promise<void>) {
  busy = label;
  error = undefined;
  notice = '';
  render();
  try {
    await fn();
  } catch (e) {
    setError(e, step);
  } finally {
    busy = '';
    render();
  }
}

// ------------------------------------------------------------------ Abläufe

/** Anmeldung entweder mit Passwort oder mit gespeichertem Choosy-Sitzungs-Token. */
type ChoosyCredential = { password: string } | { refreshToken: string };

/** Woher die Anmeldedaten stammen – bestimmt, was danach gespeichert wird. */
type LoginSource = 'password' | 'saved' | 'unlocked';

/** Fehlercodes, nach denen gespeicherte Anmeldedaten wertlos sind. */
const STALE_LOGIN = new Set(['CHOOSY_SESSION_EXPIRED', 'BMAP_LOGIN_INVALID', 'LOCK_DECRYPT_FAILED', 'LOCK_WRONG_DOMAIN']);
const errorCode = (e: unknown) => (e instanceof AppError ? e.details.code : '');

function connect(cred: ChoosyCredential, pin: string, source: LoginSource) {
  return run('Verbinde mit Choosy und Buy Me a Pie …', 'Verbinden', () => doConnect(cred, pin, source));
}

/**
 * Entsperrt die gespeicherte Anmeldung per Gerätesperre und verbindet.
 * Muss direkt aus einem Klick heraus starten (Browser-Vorgabe). Beim
 * automatischen Versuch nach dem Öffnen wird ein Abbruch still ignoriert.
 */
function unlockAndConnect(auto: boolean) {
  const locked = loadLocked();
  if (!locked) return Promise.resolve();
  return run('Entsperren …', 'Entsperren', async () => {
    try {
      const secrets = await unlock(locked);
      await doConnect({ refreshToken: secrets.choosyRefreshToken }, secrets.bmapPin, 'unlocked');
    } catch (e) {
      if (STALE_LOGIN.has(errorCode(e))) storeLogin();
      if (auto && errorCode(e) === 'LOCK_CANCELLED') return;
      throw e;
    }
  });
}

async function doConnect(cred: ChoosyCredential, pin: string, source: LoginSource) {
  let choosy: ChoosyClient;
  let bmap: BmapClient;
  try {
    [choosy, bmap] = await Promise.all([
      'refreshToken' in cred
        ? ChoosyClient.resume(cred.refreshToken)
        : ChoosyClient.login(settings.choosyEmail, cred.password),
      BmapClient.login(settings.bmapUser, pin),
    ]);
  } catch (e) {
    // Gespeicherte Daten, die nicht mehr funktionieren, sofort vergessen
    if (source !== 'password' && STALE_LOGIN.has(errorCode(e))) storeLogin();
    throw e;
  }
  saveSettings(settings);
  currentLogin = { choosyRefreshToken: choosy.refreshToken, bmapPin: pin };
  if (!settings.remember) {
    storeLogin();
  } else if (source !== 'unlocked') {
    if (source === 'password' && loadLocked()) {
      notice = 'Die Gerätesperre wurde durch die Anmeldung mit Passwort aufgehoben – unten kannst du sie wieder einrichten.';
    }
    storeLogin({ plain: currentLogin });
  }
  showPasswordLogin = false;
  Object.assign(draft, { password: '', pin: '' });
  const [lists, snapshot] = await Promise.all([bmap.lists(), loadChoosy(choosy)]);
  session = {
    choosy,
    bmap,
    lists,
    snapshot,
    selected: selectDefaultTrips(snapshot.trips, todayLocal(), settings.days),
  };
  if (!lists.some((l) => l.id === settings.listId)) settings.listId = '';
  await loadTarget();
}

function protect() {
  const login = currentLogin;
  if (!login) return;
  return run('Gerätesperre einrichten …', 'Gerätesperre einrichten', async () => {
    const userId = settings.lockUserId ? fromB64(settings.lockUserId) : randomBytes(16);
    settings.lockUserId = toB64(userId);
    saveSettings(settings);
    const locked = await createLock(login, userId, settings.choosyEmail || settings.bmapUser || 'Einkaufsliste');
    storeLogin({ locked });
    notice = 'Geschützt. Beim nächsten Öffnen entsperrst du mit Fingerabdruck, Gesicht oder Geräte-PIN.';
  });
}

function unprotect() {
  if (!currentLogin) return;
  storeLogin({ plain: currentLogin });
  notice = 'Die Gerätesperre ist aufgehoben. Die Anmeldung bleibt ungeschützt gespeichert.';
  render();
}

async function loadTarget() {
  if (!session) return;
  session.bmapItems = undefined;
  session.preview = undefined;
  if (!settings.listId) return;
  session.bmapItems = await session.bmap.items(settings.listId);
  recompute();
}

function recompute() {
  if (!session?.bmapItems || !settings.listId) return;
  session.preview = buildPreview(session.snapshot, session.selected, session.bmapItems, loadState(settings.listId));
}

async function refresh() {
  if (!session) return;
  const s = session;
  await run('Lade aktuelle Daten …', 'Aktualisieren', async () => {
    const [lists, snapshot] = await Promise.all([s.bmap.lists(), loadChoosy(s.choosy)]);
    // Auswahl beibehalten, neue Einkäufe nach Standardregel ergänzen
    const known = new Set(s.snapshot.trips.map((t) => t.id));
    const defaults = selectDefaultTrips(snapshot.trips, todayLocal(), settings.days);
    s.selected = new Set(
      snapshot.trips
        .filter((t) => (known.has(t.id) ? s.selected.has(t.id) : defaults.has(t.id)))
        .map((t) => t.id),
    );
    Object.assign(s, { lists, snapshot });
    await loadTarget();
  });
}

async function transfer() {
  const s = session;
  if (!s?.preview || !settings.listId) return;
  const listId = settings.listId;
  const actions = s.preview.actions;
  const total = actions.filter(isChange).length;
  await run(`Übertrage 0 von ${total} …`, 'Übertragen', async () => {
    try {
      const result = await applyActions(s.bmap, listId, actions, loadState(listId), {
        onState: saveState,
        onProgress: (done) => {
          busy = `Übertrage ${done} von ${total} …`;
          render();
        },
      });
      notice = `${result.changes} ${result.changes === 1 ? 'Änderung' : 'Änderungen'} nach „${listName()}“ übertragen.`;
    } finally {
      // Auch nach Fehlern den echten Stand neu laden
      try {
        await loadTarget();
      } catch {
        /* der ursprüngliche Fehler ist wichtiger */
      }
    }
  });
}

function listName() {
  return session?.lists.find((l) => l.id === settings.listId)?.name ?? '';
}

// ------------------------------------------------------------------ Darstellung

const dateFmt = new Intl.DateTimeFormat('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' });
function tripLabel(t: ShoppingTrip): string {
  const date = t.shopping_date ? dateFmt.format(new Date(`${t.shopping_date}T12:00:00`)) : 'ohne Datum';
  return [t.custom_name || t.name || 'Einkauf', date].join(' · ');
}

const SKIP_TEXT: Record<SkipReason, string> = {
  user_item: 'steht schon auf der Liste',
  already_bought: 'schon abgehakt',
  user_removed: 'wurde in Buy Me a Pie gelöscht',
  user_edited: 'wurde von Hand geändert – bleibt so',
};

function render() {
  const active = document.activeElement as HTMLElement | null;
  const focusId = active?.id;
  const parts: Child[] = [
    h('header', { class: 'top' }, h('h1', {}, 'Choosy ', h('span', { class: 'arrow' }, '→'), ' Buy Me a Pie')),
    busy ? h('div', { class: 'status busy', role: 'status' }, h('span', { class: 'spinner' }), busy) : null,
    notice ? h('div', { class: 'status ok', role: 'status' }, notice) : null,
    error ? renderError() : null,
    session ? renderSession(session) : loadLocked() && settings.remember && !showPasswordLogin ? renderUnlock() : renderLogin(),
    session ? renderDevice() : null,
    renderFooter(),
  ];
  root.replaceChildren(...parts.filter((p): p is Node | string => Boolean(p)));
  if (focusId) document.getElementById(focusId)?.focus();
}

function renderError() {
  const { err, report } = error!;
  const copyBtn = h('button', {
    class: 'secondary small',
    type: 'button',
    on: {
      click: async () => {
        try {
          await navigator.clipboard.writeText(report);
          copyBtn.textContent = 'Kopiert ✓';
        } catch {
          copyBtn.textContent = 'Kopieren nicht möglich – Text unten markieren';
        }
      },
    },
  }, 'Fehlerbericht kopieren');
  return h(
    'section',
    { class: 'card error', role: 'alert' },
    h('h2', {}, 'Das hat nicht geklappt'),
    h('p', {}, err.userMessage),
    h('p', { class: 'muted' }, 'Fehlercode: ', h('code', {}, err.details.code), err.details.step ? ` · Schritt: ${err.details.step}` : ''),
    h('div', { class: 'row' }, copyBtn),
    h('details', {}, h('summary', {}, 'Technische Details'), h('pre', {}, report)),
  );
}

function field(id: string, label: string, input: HTMLInputElement | HTMLSelectElement, hint?: string) {
  return h('label', { class: 'field', for: id }, h('span', {}, label), input, hint ? h('small', {}, hint) : null);
}

function renderLogin() {
  const secrets = loadSecrets();
  const pwValue = draft.password;
  const pinValue = draft.pin || secrets?.bmapPin || '';
  const email = h('input', { id: 'choosyEmail', type: 'email', autocomplete: 'username', value: settings.choosyEmail, required: true });
  const pw = h('input', { id: 'choosyPw', type: 'password', autocomplete: 'current-password', value: pwValue, required: true });
  const user = h('input', { id: 'bmapUser', type: 'text', autocomplete: 'off', autocapitalize: 'off', value: settings.bmapUser, required: true });
  const pin = h('input', { id: 'bmapPin', type: 'password', autocomplete: 'off', inputmode: 'numeric', value: pinValue, required: true });
  const remember = h('input', { id: 'remember', type: 'checkbox', checked: settings.remember });

  const form = h(
    'form',
    {
      class: 'card',
      on: {
        submit: (e) => {
          e.preventDefault();
          Object.assign(settings, { choosyEmail: email.value.trim(), bmapUser: user.value.trim(), remember: remember.checked });
          if (!remember.checked) storeLogin();
          Object.assign(draft, { password: pw.value, pin: pin.value });
          void connect({ password: pw.value }, pin.value, 'password');
        },
      },
    },
    h('h2', {}, 'Anmelden'),
    secrets && settings.remember
      ? h(
          'div',
          { class: 'resume' },
          h('p', {}, 'Auf diesem Gerät ist noch eine Anmeldung gespeichert.'),
          h(
            'button',
            {
              type: 'button',
              disabled: Boolean(busy),
              on: { click: () => void connect({ refreshToken: secrets.choosyRefreshToken }, secrets.bmapPin, 'saved') },
            },
            'Erneut verbinden',
          ),
        )
      : null,
    h('fieldset', {}, h('legend', {}, 'Choosy'), field('choosyEmail', 'E-Mail', email), field('choosyPw', 'Passwort', pw)),
    h(
      'fieldset',
      {},
      h('legend', {}, 'Buy Me a Pie'),
      field('bmapUser', 'Login', user, 'Der Login aus der Buy-Me-a-Pie-App (oft die E-Mail-Adresse)'),
      field('bmapPin', 'PIN', pin),
    ),
    h('label', { class: 'check' }, remember, h('span', {}, 'Angemeldet bleiben')),
    h(
      'p',
      { class: 'muted small' },
      'Die Zugangsdaten gehen direkt von diesem Browser an Choosy und Buy Me a Pie – es gibt keinen Server dazwischen. ',
      storageAvailable()
        ? 'Beim Angemeldet-Bleiben speichert dieser Browser dein Choosy-Passwort nicht, sondern nur eine Choosy-Sitzung (wird ungültig, wenn du dein Choosy-Passwort änderst) sowie die Buy-Me-a-Pie-PIN.'
        : 'Dieser Browser erlaubt kein Speichern.',
    ),
    h('button', { type: 'submit', disabled: Boolean(busy) }, 'Verbinden'),
  );
  return form;
}

function renderSession(s: Session) {
  const listSelect = h(
    'select',
    {
      id: 'list',
      disabled: Boolean(busy),
      on: {
        change: (e) => {
          settings.listId = (e.target as HTMLSelectElement).value;
          saveSettings(settings);
          void run('Lade Liste …', 'Zielliste laden', loadTarget);
        },
      },
    },
    h('option', { value: '', selected: !settings.listId }, '– Liste wählen –'),
    ...s.lists.map((l) => h('option', { value: l.id, selected: l.id === settings.listId }, l.name)),
  );

  const days = h('input', {
    id: 'days',
    type: 'number',
    min: '0',
    max: '60',
    inputmode: 'numeric',
    value: String(settings.days),
    disabled: Boolean(busy),
    on: {
      change: (e) => {
        const n = Math.max(0, Math.min(60, Number((e.target as HTMLInputElement).value) || 0));
        settings.days = n;
        saveSettings(settings);
        s.selected = selectDefaultTrips(s.snapshot.trips, todayLocal(), n);
        recompute();
        render();
      },
    },
  });

  const trips = s.snapshot.trips.filter(isOpenTrip).sort((a, b) => (a.shopping_date ?? '').localeCompare(b.shopping_date ?? ''));
  const tripList = trips.length
    ? h(
        'ul',
        { class: 'trips' },
        ...trips.map((t) => {
          const count = s.snapshot.items.filter((i) => i.shopping_trip_id === t.id && isPendingGrocery(i)).length;
          const cb = h('input', {
            type: 'checkbox',
            checked: s.selected.has(t.id),
            disabled: Boolean(busy),
            on: {
              change: (e) => {
                if ((e.target as HTMLInputElement).checked) s.selected.add(t.id);
                else s.selected.delete(t.id);
                recompute();
                render();
              },
            },
          });
          return h(
            'li',
            {},
            h('label', { class: 'check' }, cb, h('span', {}, tripLabel(t), h('small', {}, ` ${t.retailer?.name ?? ''} · ${count} Artikel`))),
          );
        }),
      )
    : h('p', { class: 'muted' }, 'In Choosy gibt es gerade keine offenen Einkäufe.');

  return h(
    'div',
    {},
    h(
      'section',
      { class: 'card' },
      h('h2', {}, 'Was soll übertragen werden?'),
      field('list', 'Ziel-Liste in Buy Me a Pie', listSelect),
      h('div', { class: 'field inline' }, h('span', {}, 'Einkäufe der nächsten'), days, h('span', {}, 'Tage vorauswählen')),
      tripList,
    ),
    s.preview ? renderPreview(s.preview) : null,
  );
}

function renderPreview(p: Preview) {
  const by = <K extends Action['kind']>(k: K) => p.actions.filter((a): a is Extract<Action, { kind: K }> => a.kind === k);
  const adds = by('add');
  const updates = by('update');
  const deletes = by('delete');
  const skips = by('skip');
  const keeps = by('keep');
  const changes = adds.length + updates.length + deletes.length;

  const group = (title: string, cls: string, rows: HTMLElement[], open = true) =>
    rows.length ? h('details', { class: `group ${cls}`, open }, h('summary', {}, `${title} (${rows.length})`), h('ul', { class: 'items' }, ...rows)) : null;
  const row = (title: string, amount: string, note?: string) =>
    h('li', {}, h('span', { class: 'title' }, title), h('span', { class: 'amount' }, amount), note ? h('small', {}, note) : null);

  return h(
    'section',
    { class: 'card' },
    h('h2', {}, `Vorschau für „${listName()}“`),
    p.unknownProducts.length
      ? h('p', { class: 'warn' }, `${p.unknownProducts.length} Artikel hat Choosy ohne Namen geliefert („Unbekannter Artikel“).`)
      : null,
    changes === 0 ? h('p', { class: 'muted' }, 'Alles aktuell – nichts zu übertragen.') : null,
    group('Neu', 'add', adds.map((a) => row(a.title, a.amount))),
    group('Ändern', 'update', updates.map((a) =>
        row(
          a.title,
          a.previousAmount === a.amount ? a.amount : `${a.previousAmount || '–'} → ${a.amount}`,
          a.reactivate ? 'war abgehakt – kommt wieder auf die Liste' : undefined,
        ),
      )),
    group('Entfernen', 'delete', deletes.map((a) => row(a.title, a.amount, 'nicht mehr in Choosy'))),
    group('Übersprungen', 'skip', skips.map((a) => row(a.title, a.amount, SKIP_TEXT[a.reason])), false),
    keeps.length ? h('p', { class: 'muted small' }, `${keeps.length} Artikel sind bereits aktuell.`) : null,
    h(
      'div',
      { class: 'actions' },
      h('button', { type: 'button', disabled: Boolean(busy) || changes === 0, on: { click: () => void transfer() } }, changes ? `${changes} ${changes === 1 ? 'Änderung' : 'Änderungen'} übertragen` : 'Nichts zu tun'),
      h('button', { type: 'button', class: 'secondary', disabled: Boolean(busy), on: { click: () => void refresh() } }, 'Neu laden'),
    ),
  );
}

function renderUnlock() {
  return h(
    'section',
    { class: 'card' },
    h('h2', {}, 'Gesperrt'),
    h('p', {}, 'Die gespeicherte Anmeldung ist mit der Gerätesperre geschützt.'),
    h(
      'div',
      { class: 'actions' },
      h('button', { type: 'button', disabled: Boolean(busy), on: { click: () => void unlockAndConnect(false) } }, 'Entsperren'),
    ),
    h(
      'button',
      {
        type: 'button',
        class: 'link',
        on: {
          click: () => {
            showPasswordLogin = true;
            error = undefined;
            render();
          },
        },
      },
      'Stattdessen mit Passwort anmelden',
    ),
  );
}

/** Schutz der gespeicherten Anmeldung auf diesem Gerät. */
function renderDevice() {
  if (!settings.remember || !currentLogin) return null;
  if (loadLocked()) {
    return h(
      'section',
      { class: 'card device' },
      h('h2', {}, 'Dieses Gerät'),
      h('p', {}, 'Die gespeicherte Anmeldung ist mit der Gerätesperre geschützt (Fingerabdruck, Gesicht oder Geräte-PIN).'),
      h('button', { type: 'button', class: 'secondary small', disabled: Boolean(busy), on: { click: unprotect } }, 'Schutz aufheben'),
    );
  }
  if (!lockAvailable) return null;
  return h(
    'section',
    { class: 'card device' },
    h('h2', {}, 'Dieses Gerät'),
    h(
      'p',
      {},
      'Die Anmeldung ist gespeichert, aber nicht zusätzlich geschützt. Mit der Gerätesperre wird sie verschlüsselt und lässt sich nur nach Fingerabdruck, Gesicht oder Geräte-PIN verwenden.',
    ),
    h(
      'button',
      { type: 'button', class: 'secondary small', disabled: Boolean(busy), on: { click: () => void protect() } },
      'Mit Gerätesperre schützen',
    ),
  );
}

function renderFooter() {
  return h(
    'footer',
    {},
    session || loadSecrets() || loadLocked()
      ? h(
          'button',
          {
            type: 'button',
            class: 'link',
            on: {
              click: () => {
                // Abmelden = Sitzung beenden UND gespeicherte Anmeldung löschen
                session = undefined;
                currentLogin = undefined;
                showPasswordLogin = false;
                storeLogin();
                Object.assign(draft, { password: '', pin: '' });
                error = undefined;
                notice = 'Abgemeldet. Auf diesem Gerät ist keine Anmeldung mehr gespeichert.';
                render();
              },
            },
          },
          'Abmelden',
        )
      : null,
    h('span', { class: 'muted small' }, `Version ${VERSION} · inoffiziell, nicht von Choosy oder Buy Me a Pie`),
  );
}

// ------------------------------------------------------------------ Start

render();
void lockSupported().then((ok) => {
  lockAvailable = ok;
  render();
});
if (settings.remember && settings.bmapUser) {
  const remembered = loadSecrets();
  if (loadLocked()) void unlockAndConnect(true);
  else if (remembered) void connect({ refreshToken: remembered.choosyRefreshToken }, remembered.bmapPin, 'saved');
}

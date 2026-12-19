/**
 * Abgleich-Logik ohne Netzwerkzugriffe.
 *
 * 1. selectDefaultTrips: welche Choosy-Einkäufe standardmäßig übertragen werden
 * 2. buildDesired:       Artikel zusammenfassen, Mengen addieren und aufrunden
 * 3. planSync:           Soll-Zustand mit der Buy-Me-a-Pie-Liste abgleichen
 *
 * Grundsatz: Die App fasst nur Einträge an, die sie selbst angelegt hat und
 * die seitdem niemand verändert hat. Was sie angelegt hat, steht im SyncState.
 */
import type { BmapItem } from './bmap.ts';
import type { GroceryItem, Product, ShoppingTrip } from './choosy.ts';

// ---------------------------------------------------------------- Datum

/** Heutiges Datum (lokale Zeit) als YYYY-MM-DD. */
export function todayLocal(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- Einkäufe

export function isOpenTrip(t: ShoppingTrip): boolean {
  return t.status === 'open' && !t.finished_at;
}

/**
 * Standardauswahl: alle offenen Einkäufe, die spätestens in `days` Tagen
 * stattfinden. Überfällige, aber noch offene Einkäufe zählen mit.
 */
export function selectDefaultTrips(trips: ShoppingTrip[], today: string, days: number): Set<string> {
  const until = addDays(today, days);
  return new Set(
    trips.filter((t) => isOpenTrip(t) && (!t.shopping_date || t.shopping_date <= until)).map((t) => t.id),
  );
}

// ---------------------------------------------------------------- Mengen

const UNIT_LABELS: Record<string, string> = {
  milligram: 'mg',
  gram: 'g',
  kilogram: 'kg',
  milliliter: 'ml',
  centiliter: 'cl',
  liter: 'l',
  pieces: 'Stück',
  piece: 'Stück',
  bunch: 'Bund',
  handful: 'Handvoll',
  pack: 'Packung',
  can: 'Dose',
  jar: 'Glas',
  bottle: 'Flasche',
  tablespoon: 'EL',
  teaspoon: 'TL',
  pinch: 'Prise',
  clove: 'Zehe',
  slice: 'Scheibe',
  cup: 'Tasse',
  stalk: 'Stange',
  leaf: 'Blatt',
  sprig: 'Zweig',
};

/** Einheiten ohne sinnvolle Menge ("etwas", "nach Geschmack"). */
const UNITLESS = new Set(['few', 'some', 'to_taste']);

export function unitLabel(code: string): string {
  return UNIT_LABELS[code] ?? code;
}

/** Summen je Einheit → "56 g" oder "200 g + 2 Stück". Rundet auf ganze Zahlen auf. */
export function formatAmount(byUnit: Map<string, number>): string {
  const parts: string[] = [];
  for (const [unit, value] of byUnit) {
    if (UNITLESS.has(unit) || !(value > 0)) continue;
    // kleine Toleranz gegen Gleitkomma-Artefakte wie 10.000000000002
    parts.push(`${Math.ceil(value - 1e-9)} ${unitLabel(unit)}`);
  }
  return parts.join(' + ');
}

// ---------------------------------------------------------------- Soll-Zustand

export interface DesiredItem {
  /** Stabiler Schlüssel: p:<product_id> oder c:<eigener Name> */
  key: string;
  title: string;
  amount: string;
  /** Choosy-Artikel, aus denen dieser Eintrag entstanden ist */
  groceryIds: string[];
  tripIds: string[];
}

export function normalizeTitle(s: string): string {
  return s.trim().replace(/\s+/g, ' ').toLocaleLowerCase('de');
}

export function isPendingGrocery(i: GroceryItem): boolean {
  return !i.deleted_at && !i.shopped_at;
}

export function buildDesired(
  selectedTripIds: Set<string>,
  items: GroceryItem[],
  products: Map<string, Product>,
): DesiredItem[] {
  const acc = new Map<string, DesiredItem & { byUnit: Map<string, number> }>();
  for (const i of items) {
    if (!isPendingGrocery(i) || !i.shopping_trip_id || !selectedTripIds.has(i.shopping_trip_id)) continue;
    const custom = i.custom_name?.trim();
    const key = i.product_id ? `p:${i.product_id}` : custom ? `c:${normalizeTitle(custom)}` : undefined;
    if (!key) continue;
    const title =
      custom || (i.product_id && products.get(i.product_id)?.name_de?.trim()) || 'Unbekannter Artikel';

    let d = acc.get(key);
    if (!d) {
      d = { key, title, amount: '', groceryIds: [], tripIds: [], byUnit: new Map() };
      acc.set(key, d);
    }
    d.groceryIds.push(i.id);
    if (!d.tripIds.includes(i.shopping_trip_id)) d.tripIds.push(i.shopping_trip_id);
    const a = i.shopping_amount;
    if (a && typeof a.value === 'number' && a.unit?.code) {
      d.byUnit.set(a.unit.code, (d.byUnit.get(a.unit.code) ?? 0) + a.value);
    }
  }
  return [...acc.values()]
    .map(({ byUnit, ...d }) => ({ ...d, amount: formatAmount(byUnit), groceryIds: d.groceryIds.sort() }))
    .sort((a, b) => a.title.localeCompare(b.title, 'de'));
}

// ---------------------------------------------------------------- Gedächtnis

export interface TrackedItem {
  itemId: string;
  /** Titel und Menge, wie die App sie zuletzt geschrieben hat */
  title: string;
  amount: string;
  groceryIds: string[];
}

export interface SyncState {
  version: 1;
  listId: string;
  tracked: Record<string, TrackedItem>;
}

export function emptyState(listId: string): SyncState {
  return { version: 1, listId, tracked: {} };
}

// ---------------------------------------------------------------- Abgleich

export type SkipReason =
  /** Steht schon auf der Liste, von euch selbst eingetragen */
  | 'user_item'
  /** Von der App angelegt und bereits abgehakt */
  | 'already_bought'
  /** Von der App angelegt, aber von euch gelöscht */
  | 'user_removed'
  /** Von der App angelegt, aber von euch geändert → wird nicht mehr angefasst */
  | 'user_edited';

export type Action =
  | { kind: 'add'; key: string; title: string; amount: string; groceryIds: string[] }
  | {
      kind: 'update';
      key: string;
      itemId: string;
      title: string;
      amount: string;
      previousAmount: string;
      /** Abgehakten Eintrag wieder aktivieren */
      reactivate: boolean;
      groceryIds: string[];
    }
  | { kind: 'delete'; key: string; itemId: string; title: string; amount: string }
  /** Nichts zu tun; Gedächtnis wird nur aktualisiert */
  | { kind: 'keep'; key: string; title: string; amount: string; groceryIds: string[] }
  | { kind: 'skip'; key: string; title: string; amount: string; reason: SkipReason }
  /** Nicht mehr benötigt, aber nicht (mehr) von der App verwaltet → nur vergessen */
  | { kind: 'forget'; key: string; title: string };

/** Aktionen, die die Buy-Me-a-Pie-Liste verändern. */
export const isChange = (a: Action): boolean => a.kind === 'add' || a.kind === 'update' || a.kind === 'delete';

export function planSync(desired: DesiredItem[], bmapItems: BmapItem[], state: SyncState): Action[] {
  const byId = new Map(bmapItems.map((i) => [i.id, i]));
  const live = bmapItems.filter((i) => !i.deleted);
  const trackedIds = new Set(Object.values(state.tracked).map((t) => t.itemId));
  const byTitle = (title: string) =>
    live.filter((i) => !trackedIds.has(i.id) && normalizeTitle(i.title) === normalizeTitle(title));

  const actions: Action[] = [];
  const desiredKeys = new Set<string>();

  for (const d of desired) {
    desiredKeys.add(d.key);
    const tracked = state.tracked[d.key];

    if (tracked) {
      const item = byId.get(tracked.itemId);
      const hasNewNeed = d.groceryIds.some((g) => !tracked.groceryIds.includes(g));

      if (!item || item.deleted) {
        actions.push(
          hasNewNeed
            ? { kind: 'add', key: d.key, title: d.title, amount: d.amount, groceryIds: d.groceryIds }
            : { kind: 'skip', key: d.key, title: d.title, amount: d.amount, reason: 'user_removed' },
        );
      } else if (item.title !== tracked.title || item.amount !== tracked.amount) {
        actions.push({ kind: 'skip', key: d.key, title: item.title, amount: item.amount, reason: 'user_edited' });
      } else if (item.is_purchased) {
        actions.push(
          hasNewNeed
            ? {
                kind: 'update',
                key: d.key,
                itemId: item.id,
                title: d.title,
                amount: d.amount,
                previousAmount: item.amount,
                reactivate: true,
                groceryIds: d.groceryIds,
              }
            : { kind: 'skip', key: d.key, title: d.title, amount: item.amount, reason: 'already_bought' },
        );
      } else if (item.amount !== d.amount || item.title !== d.title) {
        actions.push({
          kind: 'update',
          key: d.key,
          itemId: item.id,
          title: d.title,
          amount: d.amount,
          previousAmount: item.amount,
          reactivate: false,
          groceryIds: d.groceryIds,
        });
      } else {
        actions.push({ kind: 'keep', key: d.key, title: d.title, amount: d.amount, groceryIds: d.groceryIds });
      }
      continue;
    }

    // Noch nicht von der App verwaltet
    const matches = byTitle(d.title);
    const open = matches.find((i) => !i.is_purchased);
    if (open) {
      actions.push({ kind: 'skip', key: d.key, title: open.title, amount: open.amount, reason: 'user_item' });
      continue;
    }
    const bought = matches.find((i) => i.is_purchased);
    if (bought) {
      // Abgehakten Eintrag wiederverwenden statt ein Duplikat anzulegen
      trackedIds.add(bought.id);
      actions.push({
        kind: 'update',
        key: d.key,
        itemId: bought.id,
        title: bought.title,
        amount: d.amount,
        previousAmount: bought.amount,
        reactivate: true,
        groceryIds: d.groceryIds,
      });
      continue;
    }
    actions.push({ kind: 'add', key: d.key, title: d.title, amount: d.amount, groceryIds: d.groceryIds });
  }

  for (const [key, tracked] of Object.entries(state.tracked)) {
    if (desiredKeys.has(key)) continue;
    const item = byId.get(tracked.itemId);
    const untouched =
      item && !item.deleted && !item.is_purchased && item.title === tracked.title && item.amount === tracked.amount;
    actions.push(
      untouched
        ? { kind: 'delete', key, itemId: tracked.itemId, title: tracked.title, amount: tracked.amount }
        : { kind: 'forget', key, title: tracked.title },
    );
  }
  return actions;
}

/** Wendet das Ergebnis einer (erfolgreich ausgeführten) Aktion auf das Gedächtnis an. */
export function applyToState(state: SyncState, action: Action, result?: { id: string; title?: string; amount?: string }): void {
  switch (action.kind) {
    case 'add':
    case 'update':
      state.tracked[action.key] = {
        itemId: result?.id ?? (action.kind === 'update' ? action.itemId : ''),
        title: result?.title ?? action.title,
        amount: result?.amount ?? action.amount,
        groceryIds: action.groceryIds,
      };
      break;
    case 'keep':
      if (state.tracked[action.key]) state.tracked[action.key].groceryIds = action.groceryIds;
      break;
    case 'delete':
    case 'forget':
      delete state.tracked[action.key];
      break;
    case 'skip':
      if (action.reason === 'user_edited') delete state.tracked[action.key];
      break;
  }
}

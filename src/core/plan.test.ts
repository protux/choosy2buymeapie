import { describe, expect, it } from 'vitest';
import type { BmapItem } from './bmap.ts';
import type { GroceryItem, Product, ShoppingTrip } from './choosy.ts';
import {
  addDays,
  applyToState,
  buildDesired,
  emptyState,
  formatAmount,
  planSync,
  selectDefaultTrips,
  type Action,
  type DesiredItem,
  type SyncState,
} from './plan.ts';

const trip = (id: string, date: string | null, status = 'open'): ShoppingTrip => ({
  id,
  name: null,
  custom_name: null,
  status,
  shopping_date: date,
  finished_at: null,
});

let gid = 0;
const grocery = (trip: string, product: string | null, value?: number, unit = 'gram', extra: Partial<GroceryItem> = {}): GroceryItem => ({
  id: `g${++gid}`,
  shopping_trip_id: trip,
  product_id: product,
  custom_name: null,
  shopping_amount: value === undefined ? null : { value, unit: { code: unit } },
  deleted_at: null,
  shopped_at: null,
  ...extra,
});

const products = new Map<string, Product>([
  ['karotte', { id: 'karotte', name_de: 'Karotte' }],
  ['brot', { id: 'brot', name_de: 'Vollkornbrot' }],
  ['salz', { id: 'salz', name_de: 'Salz' }],
]);

const item = (id: string, title: string, amount: string, extra: Partial<BmapItem> = {}): BmapItem => ({
  id,
  title,
  amount,
  is_purchased: false,
  deleted: false,
  ...extra,
});

const want = (key: string, title: string, amount: string, groceryIds = ['x1']): DesiredItem => ({
  key,
  title,
  amount,
  groceryIds,
  tripIds: ['t1'],
});

const stateWith = (tracked: SyncState['tracked']): SyncState => ({ ...emptyState('L'), tracked });

const kinds = (actions: Action[]) => actions.map((a) => `${a.kind}:${a.title}${'reason' in a ? `:${a.reason}` : ''}`);

describe('selectDefaultTrips', () => {
  const trips = [
    trip('past', '2026-12-18'),
    trip('soon', '2026-12-26'),
    trip('later', '2026-12-27'),
    trip('nodate', null),
    trip('done', '2026-12-20', 'finished'),
  ];
  it('nimmt offene Einkäufe bis heute+7 inkl. überfälliger und undatierter', () => {
    expect([...selectDefaultTrips(trips, '2026-12-19', 7)].sort()).toEqual(['nodate', 'past', 'soon']);
  });
  it('addDays über Monatsgrenze', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
  });
});

describe('formatAmount', () => {
  it('rundet auf ganze Zahlen auf', () => {
    expect(formatAmount(new Map([['milliliter', 10.714285714285715]]))).toBe('11 ml');
    expect(formatAmount(new Map([['gram', 3.5]]))).toBe('4 g');
    expect(formatAmount(new Map([['gram', 55]]))).toBe('55 g');
  });
  it('ignoriert Gleitkomma-Artefakte', () => {
    expect(formatAmount(new Map([['gram', 0.1 + 0.2 + 9.7]]))).toBe('10 g');
  });
  it('kombiniert mehrere Einheiten und lässt "nach Geschmack" weg', () => {
    expect(formatAmount(new Map([['gram', 200], ['pieces', 1.5], ['to_taste', 1]]))).toBe('200 g + 2 Stück');
    expect(formatAmount(new Map([['to_taste', 1]]))).toBe('');
  });
});

describe('buildDesired', () => {
  it('fasst gleiche Produkte über Einkäufe zusammen und rundet erst die Summe', () => {
    const items = [
      grocery('t1', 'brot', 27.5),
      grocery('t2', 'brot', 27.4),
      grocery('t1', 'karotte', 55),
      grocery('t3', 'karotte', 100), // nicht ausgewählt
    ];
    const d = buildDesired(new Set(['t1', 't2']), items, products);
    expect(d.map((x) => [x.title, x.amount, x.tripIds.length])).toEqual([
      ['Karotte', '55 g', 1],
      ['Vollkornbrot', '55 g', 2],
    ]);
  });
  it('überspringt gelöschte, gekaufte und verwendet eigene Namen', () => {
    const items = [
      grocery('t1', 'karotte', 10, 'gram', { deleted_at: '2026-01-01' }),
      grocery('t1', 'brot', 10, 'gram', { shopped_at: '2026-01-01' }),
      grocery('t1', null, 2, 'pieces', { custom_name: '  Geschenkpapier ' }),
      grocery('t1', 'unbekannt', 1, 'pieces'),
    ];
    const d = buildDesired(new Set(['t1']), items, products);
    expect(d.map((x) => [x.key, x.title, x.amount])).toEqual([
      ['c:geschenkpapier', 'Geschenkpapier', '2 Stück'],
      ['p:unbekannt', 'Unbekannter Artikel', '1 Stück'],
    ]);
  });
});

describe('planSync', () => {
  it('legt fehlende Artikel an', () => {
    expect(kinds(planSync([want('p:k', 'Karotte', '55 g')], [], emptyState('L')))).toEqual(['add:Karotte']);
  });

  it('lässt eigene, nicht abgehakte Einträge in Ruhe (Groß-/Kleinschreibung egal)', () => {
    const actions = planSync([want('p:k', 'Karotte', '55 g')], [item('u1', 'karotte ', '1 kg')], emptyState('L'));
    expect(kinds(actions)).toEqual(['skip:karotte :user_item']);
  });

  it('verwendet abgehakte eigene Einträge wieder statt Duplikate anzulegen', () => {
    const actions = planSync(
      [want('p:k', 'Karotte', '55 g')],
      [item('u1', 'Karotte', '', { is_purchased: true })],
      emptyState('L'),
    );
    expect(actions).toEqual([
      expect.objectContaining({ kind: 'update', itemId: 'u1', reactivate: true, amount: '55 g' }),
    ]);
  });

  it('passt die Menge eigener Einträge an', () => {
    const state = stateWith({ 'p:k': { itemId: 'a1', title: 'Karotte', amount: '55 g', groceryIds: ['x1'] } });
    const actions = planSync([want('p:k', 'Karotte', '80 g', ['x1', 'x2'])], [item('a1', 'Karotte', '55 g')], state);
    expect(actions).toEqual([expect.objectContaining({ kind: 'update', itemId: 'a1', amount: '80 g', reactivate: false })]);
  });

  it('nichts zu tun, wenn alles passt', () => {
    const state = stateWith({ 'p:k': { itemId: 'a1', title: 'Karotte', amount: '55 g', groceryIds: ['x1'] } });
    expect(kinds(planSync([want('p:k', 'Karotte', '55 g')], [item('a1', 'Karotte', '55 g')], state))).toEqual([
      'keep:Karotte',
    ]);
  });

  it('fasst von Hand geänderte Einträge nicht mehr an', () => {
    const state = stateWith({ 'p:k': { itemId: 'a1', title: 'Karotte', amount: '55 g', groceryIds: ['x1'] } });
    const actions = planSync([want('p:k', 'Karotte', '80 g')], [item('a1', 'Karotte', '1 Bund')], state);
    expect(kinds(actions)).toEqual(['skip:Karotte:user_edited']);
    applyToState(state, actions[0]);
    expect(state.tracked).toEqual({});
  });

  it('abgehakt: überspringen, außer es kommt neuer Bedarf aus Choosy dazu', () => {
    const state = stateWith({ 'p:k': { itemId: 'a1', title: 'Karotte', amount: '55 g', groceryIds: ['x1'] } });
    const bought = [item('a1', 'Karotte', '55 g', { is_purchased: true })];
    expect(kinds(planSync([want('p:k', 'Karotte', '55 g', ['x1'])], bought, state))).toEqual([
      'skip:Karotte:already_bought',
    ]);
    expect(planSync([want('p:k', 'Karotte', '30 g', ['x9'])], bought, state)).toEqual([
      expect.objectContaining({ kind: 'update', reactivate: true, amount: '30 g' }),
    ]);
  });

  it('von Hand gelöscht: nicht wieder anlegen, außer bei neuem Bedarf', () => {
    const state = stateWith({ 'p:k': { itemId: 'a1', title: 'Karotte', amount: '55 g', groceryIds: ['x1'] } });
    const gone = [item('a1', 'Karotte', '55 g', { deleted: true })];
    expect(kinds(planSync([want('p:k', 'Karotte', '55 g', ['x1'])], gone, state))).toEqual([
      'skip:Karotte:user_removed',
    ]);
    expect(kinds(planSync([want('p:k', 'Karotte', '55 g', ['x2'])], gone, state))).toEqual(['add:Karotte']);
  });

  it('entfernt nicht mehr benötigte eigene Einträge, sonst nur vergessen', () => {
    const state = stateWith({
      'p:a': { itemId: 'a1', title: 'A', amount: '1 g', groceryIds: [] },
      'p:b': { itemId: 'b1', title: 'B', amount: '1 g', groceryIds: [] },
      'p:c': { itemId: 'c1', title: 'C', amount: '1 g', groceryIds: [] },
      'p:d': { itemId: 'd1', title: 'D', amount: '1 g', groceryIds: [] },
    });
    const items = [
      item('a1', 'A', '1 g'),
      item('b1', 'B', '1 g', { is_purchased: true }),
      item('c1', 'C', '2 g'),
      // d1 existiert nicht mehr
    ];
    expect(kinds(planSync([], items, state))).toEqual(['delete:A', 'forget:B', 'forget:C', 'forget:D']);
  });

  it('übernimmt einen abgehakten Eintrag nur einmal', () => {
    const actions = planSync(
      [want('p:k', 'Karotte', '55 g'), want('c:karotte', 'Karotte', '1 Stück')],
      [item('u1', 'Karotte', '', { is_purchased: true })],
      emptyState('L'),
    );
    expect(kinds(actions)).toEqual(['update:Karotte', 'add:Karotte']);
  });
});

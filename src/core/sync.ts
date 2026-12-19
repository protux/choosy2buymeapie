/**
 * Ablauf eines Abgleichs. Wird von Web-App und CLI gleichermaßen genutzt.
 */
import type { BmapClient, BmapItem } from './bmap.ts';
import type { ChoosyClient, Groceries, Product } from './choosy.ts';
import { AppError, toAppError } from './errors.ts';
import { applyToState, buildDesired, isChange, planSync, type Action, type DesiredItem, type SyncState } from './plan.ts';

export interface ChoosySnapshot extends Groceries {
  products: Map<string, Product>;
}

export async function loadChoosy(choosy: ChoosyClient): Promise<ChoosySnapshot> {
  const groceries = await choosy.groceries();
  const ids = groceries.items.flatMap((i) => (i.product_id && !i.deleted_at ? [i.product_id] : []));
  const products = await choosy.products(ids);
  return { ...groceries, products };
}

export interface Preview {
  desired: DesiredItem[];
  bmapItems: BmapItem[];
  actions: Action[];
  /** Produkt-IDs, zu denen Choosy keinen Namen geliefert hat */
  unknownProducts: string[];
}

export function buildPreview(
  snapshot: ChoosySnapshot,
  selectedTripIds: Set<string>,
  bmapItems: BmapItem[],
  state: SyncState,
): Preview {
  const desired = buildDesired(selectedTripIds, snapshot.items, snapshot.products);
  const unknownProducts = desired
    .filter((d) => d.key.startsWith('p:') && !snapshot.products.has(d.key.slice(2)))
    .map((d) => d.key.slice(2));
  return { desired, bmapItems, actions: planSync(desired, bmapItems, state), unknownProducts };
}

export interface ApplyHooks {
  /** Wird nach jeder Aktion aufgerufen – Gedächtnis sofort speichern! */
  onState?: (state: SyncState) => void;
  onProgress?: (done: number, total: number, action: Action) => void;
}

/**
 * Führt die Aktionen nacheinander aus. Das Gedächtnis wird nach jeder
 * Aktion gespeichert; bricht etwas ab, kann man einfach erneut übertragen.
 */
export async function applyActions(
  bmap: BmapClient,
  listId: string,
  actions: Action[],
  state: SyncState,
  hooks: ApplyHooks = {},
): Promise<{ state: SyncState; changes: number }> {
  if (state.listId !== listId) {
    throw new AppError('Interner Fehler: Gedächtnis gehört zu einer anderen Liste.', {
      service: 'app',
      code: 'APP_STATE_MISMATCH',
      step: 'Übertragen',
    });
  }
  const changes = actions.filter(isChange);
  let done = 0;
  for (const action of actions) {
    try {
      switch (action.kind) {
        case 'add': {
          const r = await bmap.addItem(listId, action.title, action.amount);
          applyToState(state, action, r);
          break;
        }
        case 'update': {
          const r = await bmap.updateItem(listId, action.itemId, {
            title: action.title,
            amount: action.amount,
            ...(action.reactivate ? { is_purchased: false } : {}),
          });
          applyToState(state, action, r);
          break;
        }
        case 'delete':
          await bmap.deleteItem(listId, action.itemId, action.title);
          applyToState(state, action);
          break;
        default:
          applyToState(state, action);
      }
    } catch (e) {
      hooks.onState?.(state);
      const err = toAppError(e, `Übertragen: ${action.title}`);
      throw err.with({
        suffix:
          done > 0
            ? `${done} von ${changes.length} Änderungen wurden bereits übertragen. Erneutes Übertragen macht an dieser Stelle weiter.`
            : undefined,
      });
    }
    if (isChange(action)) {
      done++;
      hooks.onProgress?.(done, changes.length, action);
    }
    hooks.onState?.(state);
  }
  return { state, changes: done };
}

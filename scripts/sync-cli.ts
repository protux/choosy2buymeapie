/**
 * Kommandozeilen-Variante des Abgleichs (Node ≥ 23.6, ohne Build).
 *
 *   npm run sync -- --list "Choosy Test"            # Vorschau
 *   npm run sync -- --list "Choosy Test" --apply    # Übertragen
 *   npm run sync -- --lists                         # Buy-Me-a-Pie-Listen anzeigen
 *
 * Optionen: --days 7, --state-dir .work
 * Zugangsdaten aus .env bzw. Umgebung: CHOOSY_USERNAME, CHOOSY_PASSWORD,
 * BMAP_USERNAME, BMAP_PIN. Das Gedächtnis liegt in <state-dir>/state-<listId>.json.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { BmapClient } from '../src/core/bmap.ts';
import { ChoosyClient } from '../src/core/choosy.ts';
import { buildErrorReport, toAppError } from '../src/core/errors.ts';
import { emptyState, isChange, selectDefaultTrips, todayLocal, type Action, type SyncState } from '../src/core/plan.ts';
import { applyActions, buildPreview, loadChoosy } from '../src/core/sync.ts';

const { values: args } = parseArgs({
  options: {
    list: { type: 'string' },
    lists: { type: 'boolean', default: false },
    apply: { type: 'boolean', default: false },
    days: { type: 'string', default: '7' },
    'state-dir': { type: 'string', default: '.work' },
  },
});

function loadEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  if (existsSync('.env')) {
    for (const line of readFileSync('.env', 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  return env;
}

function describe(a: Action): string {
  switch (a.kind) {
    case 'add':
      return `+ ${a.title}  ${a.amount}`;
    case 'update':
      return `~ ${a.title}  ${a.previousAmount || '–'} → ${a.amount}${a.reactivate ? '  (wieder aktiv)' : ''}`;
    case 'delete':
      return `- ${a.title}  ${a.amount}`;
    case 'skip':
      return `  ${a.title}  (übersprungen: ${a.reason})`;
    case 'forget':
      return `  ${a.title}  (nicht mehr verwaltet)`;
    case 'keep':
      return `= ${a.title}  ${a.amount}`;
  }
}

async function main() {
  const env = loadEnv();
  const bmap = await BmapClient.login(env.BMAP_USERNAME ?? '', env.BMAP_PIN ?? '');
  const lists = await bmap.lists();

  if (args.lists || !args.list) {
    for (const l of lists) console.log(`${l.id}\t${l.name}`);
    if (!args.list) console.log('\nZielliste mit --list "<Name oder ID>" angeben.');
    return;
  }
  const target = lists.find((l) => l.id === args.list || l.name === args.list);
  if (!target) throw new Error(`Liste „${args.list}“ nicht gefunden.`);

  const choosy = await ChoosyClient.login(env.CHOOSY_USERNAME ?? '', env.CHOOSY_PASSWORD ?? '');
  const snapshot = await loadChoosy(choosy);
  const selected = selectDefaultTrips(snapshot.trips, todayLocal(), Number(args.days));

  for (const t of snapshot.trips) {
    const count = snapshot.items.filter((i) => i.shopping_trip_id === t.id && !i.deleted_at && !i.shopped_at).length;
    console.log(
      `${selected.has(t.id) ? '[x]' : '[ ]'} ${t.shopping_date ?? 'ohne Datum'}  ${t.custom_name ?? t.name ?? 'Einkauf'}  ${t.retailer?.name ?? ''}  (${count} Artikel, ${t.status})`,
    );
  }

  const stateDir = args['state-dir']!;
  mkdirSync(stateDir, { recursive: true });
  const statePath = join(stateDir, `state-${target.id}.json`);
  const state: SyncState = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : emptyState(target.id);
  const save = (s: SyncState) => writeFileSync(statePath, JSON.stringify(s, null, 2));

  const preview = buildPreview(snapshot, selected, await bmap.items(target.id), state);
  console.log(`\nZiel: ${target.name}\n`);
  for (const a of preview.actions) console.log(describe(a));
  if (preview.unknownProducts.length) console.log(`\nWarnung: ${preview.unknownProducts.length} Artikel ohne Namen.`);

  const changes = preview.actions.filter(isChange).length;
  console.log(`\n${changes} Änderung(en).`);
  if (!args.apply || changes === 0) {
    if (changes) console.log('Mit --apply übertragen.');
    save(state);
    return;
  }
  const result = await applyActions(bmap, target.id, preview.actions, state, {
    onState: save,
    onProgress: (done, total, a) => console.log(`[${done}/${total}] ${describe(a)}`),
  });
  console.log(`\nFertig: ${result.changes} Änderung(en) übertragen.`);
}

main().catch((e) => {
  const err = toAppError(e, 'CLI');
  console.error(`\nFehler: ${err.userMessage}\n\nFehlerbericht:\n${buildErrorReport(err, { client: 'cli' })}`);
  process.exit(1);
});

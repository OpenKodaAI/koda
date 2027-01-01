import type { Id } from '@koda/contracts/ids';
import type { Clock, Logger } from '../kernel';
import { isKodaError } from '../kernel';
import type { Db } from '../db';
import { parseKodaOverrides, NO_KODA_OVERRIDES } from './overrides';
import type { CatalogueEntry } from './map-entry';
import type { Resources } from './ports';
import type { PriceRuleStore } from './price-rules';
import type { CatalogueState } from './reader';
import { effectiveEntries } from './reader';
import { parseSnapshot, type ParsedSnapshot } from './snapshot';
import type { SnapshotStore } from './snapshot-store';

/**
 * Boot (L04 §5.3): the bundled snapshot from `resources/` (replacing the stored bundled row when an
 * update shipped a new one), the last good remote snapshot from the database, the Koda overrides
 * file, and the first price-rule versions. Never throws for bad data: an invalid file is logged and
 * the catalogue goes on with what it has (an empty catalogue at worst; every model is inferred).
 */

export interface BootResult {
  state: CatalogueState;
  /** Price-rule versions appended at boot, for `price_rule.added` after commit. */
  added: { id: Id<'prr'>; version: number }[];
}

function tryParse(bytes: Uint8Array, what: string, logger: Logger): ParsedSnapshot | undefined {
  try {
    return parseSnapshot(bytes);
  } catch (error) {
    const code = isKodaError(error) ? error.code : 'core.internal';
    logger.error('catalogue snapshot rejected', { what, code });
    return undefined;
  }
}

export function bootCatalogue(deps: {
  db: Db;
  clock: Clock;
  logger: Logger;
  resources: Resources;
  snapshots: SnapshotStore;
  priceRules: PriceRuleStore;
}): BootResult {
  const { db, clock, logger, resources, snapshots, priceRules } = deps;
  const koda = parseKodaOverrides(resources.read('models.overrides.json'));
  if (!koda) logger.error('catalogue overrides file rejected', { file: 'models.overrides.json' });

  const file = resources.read('catalogue.json.gz');
  if (!file) logger.warn('bundled catalogue missing', { file: 'catalogue.json.gz' });
  let bundled = file ? tryParse(file, 'bundled', logger) : undefined;
  const storedBundled = snapshots.active('bundled');
  if (!bundled && storedBundled) bundled = tryParse(storedBundled.body, 'stored bundled', logger);

  const storedRemote = snapshots.active('remote');
  const remote = storedRemote ? tryParse(storedRemote.body, 'stored remote', logger) : undefined;

  const state: CatalogueState = {
    bundled: bundled?.entries ?? new Map<string, CatalogueEntry>(),
    remote: remote?.entries ?? null,
    koda: koda ?? NO_KODA_OVERRIDES,
  };
  const added = db.write((tx) => {
    if (bundled)
      snapshots.putBundled(tx, { sha256: bundled.sha256, body: bundled.body, at: clock.now() });
    snapshots.removeRemote(tx, storedRemote && !remote ? 'all' : 'inactive');
    return priceRules.syncCatalogue(tx, effectiveEntries(state).values());
  });
  return { state, added };
}

import type { CoreToMainMethod } from '@koda/contracts/host-bridge';
import { createEventStore, createKernelMeta, type ChangeFeed, type Db } from '../db';
import { KodaError, type Clock, type IdGenerator, type Logger } from '../kernel';
import { createSecrets, type Secrets } from './create-secrets';
import type { ScryptCost } from './crypto';
import type { SecretsHostBridge, VaultKeyWrapper } from './ports';
import { createRedactor } from './redactor';
import { redactingLogger } from './redacting-logger';
import { liveCoveredEntries } from './row-mac/entries';
import type { FaultPoints } from '../kernel/faults';

/**
 * Builds `core/secrets` on a test database (used by this module's `*.test.ts` only; not exported
 * from `index.ts`). The caller passes `migratedTestDb()` and the fakes of `core/api/testing.ts`,
 * which this file may not import itself (eslint boundaries).
 */

/** A cheap scrypt for tests; one AC 23 test runs the production cost. */
export const TEST_SCRYPT_COST: ScryptCost = { N: 2 ** 10, r: 8, p: 1 };

export interface HarnessBase {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  dir: string;
}

export interface HarnessOptions {
  bridge?: SecretsHostBridge;
  keyWrapper?: VaultKeyWrapper;
  platform?: string;
  home?: string;
  dataDir?: string;
  scryptCost?: ScryptCost;
  /** Crash injection at named points (`rekey.afterBatch`). */
  fault?: (point: string) => void;
  /** M3 named fault points (`rowMac.afterStep1`…). */
  faults?: FaultPoints;
  /** Leave the row MAC unstarted (no entries registered beyond `trusted_folders`). */
  noRowMac?: boolean;
  /** The Core of an SSH host. */
  onHost?: boolean;
}

const noBridge: SecretsHostBridge = {
  call(method: CoreToMainMethod) {
    return Promise.reject(new KodaError('core.no_host', { detail: method }));
  },
};

export function secretsHarness(base: HarnessBase, options: HarnessOptions = {}): Secrets {
  const redactor = createRedactor();
  const secrets = createSecrets({
    db: base.db,
    feed: base.feed,
    events: createEventStore({ db: base.db, clock: base.clock, ids: base.ids }),
    meta: createKernelMeta({ db: base.db, clock: base.clock }),
    clock: base.clock,
    ids: base.ids,
    logger: redactingLogger(base.logger, redactor),
    bridge: options.bridge ?? noBridge,
    keyWrapper: options.keyWrapper,
    dataDir: options.dataDir ?? base.dir,
    homeDir: () => Promise.resolve(options.home ?? '/home/ada'),
    // The machine's own platform: folder trust realpaths on this file system (L03 §5.13).
    platform: options.platform ?? process.platform,
    redactor,
    scryptCost: options.scryptCost ?? TEST_SCRYPT_COST,
    ...(options.onHost ? { onHost: true } : {}),
    ...(options.fault ? { fault: options.fault } : {}),
    ...(options.faults ? { faults: options.faults } : {}),
  });
  if (!options.noRowMac) {
    // As compose's step 2: every owner's entry, then the one-time seal and the load at unlock.
    for (const entry of liveCoveredEntries(options.platform ?? process.platform)) {
      secrets.coveredRows.register(entry);
    }
    void secrets.rowMac.start();
  }
  return secrets;
}

/** Every value the Core keeps about events, as stored. */
export function eventRows(db: Db): { name: string; payload: string; audit: number }[] {
  return db.conn.prepare('select name, payload, audit from events order by seq').all() as {
    name: string;
    payload: string;
    audit: number;
  }[];
}

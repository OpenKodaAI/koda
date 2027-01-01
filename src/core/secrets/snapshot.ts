import { randomBytes } from 'node:crypto';
import { toIso, type Clock } from '../kernel';
import type { RowMac } from './row-mac/engine';
import type { CoveredReader } from './row-mac/reader';
import type { Vault } from './vault';

/**
 * The vault of a host Core (L03 §5.14, L09 §5.20, R4888). A host decides with the snapshot that its
 * desktop sent, so its own rows are the policy: there is nobody on the host who could confirm a
 * change, and a key beside the database would prove nothing. Rows are read as they are stored. The
 * data key lives in this process only, so what was sealed under it is gone after a restart.
 */
export const SNAPSHOT_MARK = 'host-snapshot-v1';
const KEY_ID = 'vk_host';

export function createSnapshotVault(clock: Clock): Vault {
  const started = clock.now();
  const key = randomBytes(32);
  let open = true;
  const nothing = () => undefined;
  const done = () => Promise.resolve();
  return {
    ready: done,
    state: () => (open ? 'unlocked' : 'locked'),
    status: () =>
      Promise.resolve({
        state: 'unlocked',
        method: null,
        backend: null,
        recoverySet: false,
        keyCreatedAt: toIso(started),
      }),
    onUnlocked: () => nothing,
    setup: done,
    unlock: done,
    setRecoveryPassphrase: done,
    rekey: () => Promise.resolve(0),
    reset: () => Promise.resolve(0),
    requireUnlocked: nothing,
    requireSigning: nothing,
    signingState: () => 'unlocked',
    activeKey: () => ({ id: KEY_ID, key }),
    keyFor: (id) => (id === KEY_ID ? key : undefined),
    close() {
      open = false;
      key.fill(0);
    },
    bindRowMac: nothing,
    prepareCovered: () => Promise.resolve({ epoch: 0 }),
    rowMac: () => SNAPSHOT_MARK,
    verifyRowMac: (_table, _key, _canonical, mac) => mac === SNAPSHOT_MARK,
    effectiveCovered: (_table, row) => ({ ...row }),
    absentCovered: (_table, row) => ({ ...row }),
    missingCovered: () => [],
    applyCovered: nothing,
    narrowCovered: nothing,
    revokeCovered: nothing,
  };
}

const reader: CoveredReader = {
  effective: (_table, row) => row,
  effectiveMany: (_table, rows) => [...rows],
  absent: (_table, row) => row,
  missing: () => [],
  capAtAsk: () => false,
  grantsApply: () => true,
};

/** The row MAC of a host Core: nothing is sealed, loaded or refused. */
export function snapshotRowMac(engine: RowMac): RowMac {
  const done = () => Promise.resolve();
  return {
    ...engine,
    start: done,
    ready: done,
    unlockLoad: done,
    load: () => Promise.resolve('verified'),
    reader,
    prepareCovered: () => Promise.resolve({ epoch: 0 }),
    rowMac: () => SNAPSHOT_MARK,
    applyCovered: () => undefined,
    verifyRowMac: (_table, _key, _canonical, mac) => mac === SNAPSHOT_MARK,
    signRow: () => SNAPSHOT_MARK,
    narrow: () => undefined,
    revoke: () => undefined,
    requestMerge: () => undefined,
    sealForReset: () => Promise.resolve({ apply: () => undefined, done: () => undefined }),
  };
}

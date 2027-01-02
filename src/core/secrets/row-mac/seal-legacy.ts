import type { Db } from '../../db';
import type { Clock, Logger } from '../../kernel';
import type { FaultPoints } from '../../kernel/faults';
import type { CoveredRows } from '../covered-rows';
import type { AnchorStore } from './anchor';
import { SEAL_MARKER_KEY, dataEpochOf, sealCovered, sealable, sealedState } from './seal';
import { stateHash } from './state';

/**
 * The one-time seal (R104, Q3; L03 §5.14 "Legacy sealing at M3" and the seed's sealing step).
 * Migrations are SQL-only, so a database whose covered rows were written before the row MAC (a
 * development build of M1/M2, or a fresh database whose seeded rows are `unsigned`) is sealed by
 * this boot step while `kernel_meta.guardrail.legacySealDone` is absent: registry reset actions,
 * covered rows `unsigned`, the anchor with the `reset` marker, and the marker in the same
 * transaction. The first unlock then signs the rows as the reset case (no cap, no report).
 *
 * On macOS (bridge anchor) a Keychain item that already exists for this instance means the
 * marker was removed by someone else: nothing is sealed and the load reports a full failure. The
 * one that this step wrote itself, with its marker and the same state, is no such item (R5840).
 */
export async function sealOnce(deps: {
  db: Db;
  clock: Clock;
  logger: Logger;
  faults: FaultPoints;
  registry: CoveredRows;
  anchor(): Promise<AnchorStore>;
}): Promise<boolean> {
  const { db } = deps;
  const marker = db.conn.prepare('select 1 from kernel_meta where key = ?').get(SEAL_MARKER_KEY);
  if (marker !== undefined || !sealable(db.conn, deps.registry)) return false;
  const dataEpoch = dataEpochOf(db.conn);
  if (dataEpoch === undefined) return false;
  const store = await deps.anchor();
  if (store.kind === 'bridge') {
    const read = await store.read();
    const hash = stateHash(sealedState(db.conn, deps.registry));
    // A start that ended between the two writes of this very step goes on with the second one.
    const begun =
      read.status === 'ok' && read.anchor.reset === dataEpoch && read.anchor.stateHash === hash;
    if (read.status === 'ok' && !begun) {
      deps.logger.warn('seal marker missing while an anchor exists: not sealed');
      return false;
    }
    if (!begun) {
      deps.faults.hit('seal.beforeAnchor');
      await store.writeAsync({ v: 1, epoch: 0, stateHash: hash, reset: dataEpoch });
    }
  }
  db.write((tx) => {
    if (store.kind === 'meta') deps.faults.hit('seal.beforeAnchor');
    sealCovered(tx.conn, deps.registry, {
      dataEpoch,
      anchor: store.kind === 'meta' ? 'meta' : 'external',
      at: deps.clock.now(),
    });
  });
  deps.logger.info('covered rows sealed');
  return true;
}

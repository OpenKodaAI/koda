import type Database from 'better-sqlite3';
import type { Db } from '../../db';
import { KodaError, type Clock, type Logger } from '../../kernel';
import type { FaultPoints } from '../../kernel/faults';
import type { CoveredRows } from '../covered-rows';
import type { AnchorStore } from './anchor';
import { activeSlot } from './replacement';
import { dataEpochOf, sealCovered, sealedState } from './seal';
import { stateHash } from './state';
import type { Anchor } from './types';

/** The covered rows in a `vault.reset`: `apply` in its transaction, `done` after it, also failed. */
export interface ResetSeal {
  apply(conn: Database.Database): void;
  done(): void;
}

const slot = (anchor: Anchor | undefined, pending: NonNullable<Anchor['pending']>): Anchor =>
  anchor ? { ...anchor, pending } : { v: 1, ...pending };

/**
 * The sealing step of `vault.reset` (L03 §5.2, §5.14, R5627). In the database the anchor changes with
 * the rows. In the Keychain it has to come first, beside the one that the rows still have, so a Core
 * that ends in between starts with the old rows and finds them right.
 *
 * A Keychain that refuses does not keep a person from the only way out of a vault that they cannot
 * open. The load then finds no anchor, and every mode stays at `ask` until they confirm.
 */
export async function sealReset(deps: {
  db: Db;
  clock: Clock;
  logger: Logger;
  faults: FaultPoints;
  registry: CoveredRows;
  anchor(): Promise<AnchorStore>;
  /** Waits for the end of the last covered write and keeps the next one out. */
  reserve(): Promise<() => void>;
}): Promise<ResetSeal> {
  const { db, registry } = deps;
  const done = await deps.reserve();
  const dataEpoch = dataEpochOf(db.conn);
  if (dataEpoch === undefined) return { apply: () => undefined, done };
  const seal = (conn: Database.Database, anchor: 'meta' | 'external') =>
    sealCovered(conn, registry, { dataEpoch, anchor, at: deps.clock.now() }).stateHash;
  try {
    const store = await deps.anchor();
    if (store.kind === 'meta') return { apply: (conn) => void seal(conn, 'meta'), done };
    const hash = stateHash(sealedState(db.conn, registry));
    const read = await store.read();
    const now = read.status === 'ok' ? activeSlot(read.anchor, (fn) => fn(db.conn)) : undefined;
    await store
      .writeAsync(slot(now, { epoch: 0, stateHash: hash, reset: dataEpoch }))
      .catch((error: unknown) => deps.logger.warn('the anchor of a vault reset failed', { error }));
    deps.faults.hit('rowMac.afterStep1');
    return {
      apply(conn) {
        // A stricter value that came while main wrote. The person can ask for the reset again.
        if (seal(conn, 'external') !== hash) throw new KodaError('db.conflict');
      },
      done,
    };
  } catch (error) {
    done();
    throw error;
  }
}

import type { Buffer } from 'node:buffer';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { canonicalRow, keyOf, macColumnOf, readCoveredRows } from '../covered-rows';
import { anchorUnavailable, type AnchorStore } from './anchor';
import { unexpectedAbsence } from './classify';
import type { LoadDeps } from './load';
import { rowMacKey, signRow, verifyRow } from './mac';
import { setMac } from './sql';
import { readState, signState, stateHash, stateMacValid, writeState } from './state';
import type { TrustedSnapshot } from './trusted';
import type { CoveredEntry } from './types';

/** The MAC changes during key rotation. Logical versions, permissions and the anchor hash do not. */
export interface RekeyRows {
  activate(tx: WriteTx): void;
  batch(tx: WriteTx, limit: number): number;
  finish(tx: WriteTx): void;
}

export interface RekeyTarget {
  id: string;
  key: Buffer;
}

type Verified = Extract<TrustedSnapshot, { mode: 'versions' }>;

function conflict(): never {
  throw new KodaError('db.conflict', { detail: 'covered rows changed during rekey' });
}

/** Check both the MAC and the signed version again inside the transaction that replaces it. */
function resign(
  deps: LoadDeps,
  target: RekeyTarget,
  snap: Verified,
  tx: WriteTx,
  entry: CoveredEntry,
  keys: string[],
) {
  const rows = readCoveredRows(tx.conn, entry, keys);
  if (rows.length !== keys.length) conflict();
  for (const row of rows) {
    const key = keyOf(entry, row);
    const canonical = canonicalRow(entry, row);
    const ver = verifyRow(row.__mac, deps.keyFor, entry.table, key, canonical);
    if (ver === null || ver !== snap.versions[entry.table]?.[key]) conflict();
    if (row.__mac.startsWith(`${target.id}:`)) continue;
    const mac = signRow(target.id, rowMacKey(target.key), entry.table, key, ver, canonical);
    setMac(tx.conn, entry, key, mac);
  }
}

function batches(
  deps: LoadDeps,
  target: RekeyTarget,
  snap: Verified,
  store: AnchorStore,
): RekeyRows {
  // The signed key set determines the work. Rebuilding it from disk would bless a replay.
  const groups = deps.registry.rowEntries().map((entry) => ({
    entry,
    keys: Object.keys(snap.versions[entry.table] ?? {}),
    offset: 0,
  }));
  const checkedState = (tx: WriteTx) => {
    const state = readState(tx.conn);
    if (stateHash(state) !== snap.hash || !stateMacValid(state, deps.keyFor)) conflict();
    return state;
  };
  return {
    activate(tx) {
      const state = checkedState(tx);
      writeState(tx.conn, { ...state, mac: signState(target.id, rowMacKey(target.key), state) });
      if (store.kind === 'meta') {
        store.writeTx(tx.conn, { v: 1, epoch: snap.epoch, stateHash: snap.hash }, target);
      }
    },
    batch(tx, limit) {
      let count = 0;
      for (const group of groups) {
        if (count === limit) break;
        const keys = group.keys.slice(group.offset, group.offset + limit - count);
        if (!keys.length) continue;
        resign(deps, target, snap, tx, group.entry, keys);
        group.offset += keys.length;
        count += keys.length;
      }
      return count;
    },
    finish(tx) {
      const state = checkedState(tx);
      if (!state.mac.startsWith(`${target.id}:`)) conflict();
      if (unexpectedAbsence(tx.conn, deps.registry, snap.versions)) conflict();
      // A writer may have put back a previously migrated row between batches.
      for (const { entry } of groups) {
        const where = entry.where ? `(${entry.where}) and ` : '';
        const old = tx.conn
          .prepare(
            `select 1 from ${entry.table} t where ${where}instr(t.${macColumnOf(entry)}, ?) <> 1 limit 1`,
          )
          .get(`${target.id}:`);
        if (old) conflict();
      }
    },
  };
}

export async function rotateCovered(
  deps: LoadDeps,
  target: RekeyTarget,
  work: (rows: RekeyRows) => number,
): Promise<number> {
  const release = await deps.protocol.reserveRekey();
  try {
    const store = await deps.anchor();
    const read = await store.read();
    const snap = deps.trusted.get();
    if (read.status !== 'ok' || snap?.mode !== 'versions') throw anchorUnavailable();
    if (
      ![read.anchor, read.anchor.pending].some(
        (a) => a?.stateHash === snap.hash && a.reset === undefined,
      )
    )
      conflict();
    return work(batches(deps, target, snap, store));
  } finally {
    release();
  }
}

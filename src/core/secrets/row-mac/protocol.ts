import type { Buffer } from 'node:buffer';
import type { Db, WriteTx } from '../../db';
import { KodaError, type CancelTimer, type Clock, type Logger } from '../../kernel';
import type { FaultPoints } from '../../kernel/faults';
import type { CoveredRows } from '../covered-rows';
import { anchorUnavailable, type AnchorStore } from './anchor';
import { rowMacKey, signRow } from './mac';
import { spoilUnconfirmed, unconfirmedState, writeMeta } from './report';
import { nextState, readState, signState, stateHash, stateMacValid, writeState } from './state';
import type { Trusted } from './trusted';
import type { Anchor, CoveredChangeInput, CoveredValue, StateRow } from './types';

/**
 * The covered-write protocol (L03 §5.14 "Write protocol", storage-secrets #3). `prepare` takes
 * the in-process mutex, reads the epoch `E` and `row_versions`, computes the next state and its
 * hash `H′` from the changed keys alone and performs anchor step 1 (macOS: a bridge call of ≤ 2 s,
 * else `vault.locked` `anchor_unavailable`). Inside the owner's `db.write`, `sign` / `apply`
 * write the next `guardrail_state` (and, off macOS, the anchor) and fail `db.conflict` when the
 * stored epoch is no longer `E`. Step 3 runs after the commit; the mutex is released then, or 5 s
 * after a ticket that was never used.
 */

export const UNUSED_TICKET_MS = 5_000;
/** The epoch that is surely on the disk. A durable transaction that changes nothing syncs nothing. */
const SYNCED_META_KEY = 'guardrail.syncedEpoch';

export interface ProtocolKeys {
  keyFor(keyId: string): Buffer | undefined;
  requireSigning(): void;
  activeKey(): { id: string; key: Buffer };
}

export interface ProtocolDeps {
  db: Db;
  clock: Clock;
  logger: Logger;
  faults: FaultPoints;
  registry: CoveredRows;
  keys: ProtocolKeys;
  anchor(): Promise<AnchorStore>;
  /** What this process verified or signed last (adv-m3 tools #2). */
  trusted: Trusted;
  /** `guardrail_state` differs from what this process last verified or signed: re-run the load. */
  onTamper(): void;
}

export interface PrepareOptions {
  /** The load's rewrite after a reset case or a full failure: `row_versions` starts from `{}`. */
  replaceVersions?: boolean;
  verifiedEpoch?: number;
  /**
   * The load (and "Confirm these permissions") judges the stored state itself against the anchor;
   * every other write must start from the state this process verified or signed last.
   */
  fromLoad?: boolean;
  /**
   * The load's plan was judged on this `guardrail_state`: a covered write committed since makes
   * the plan stale (`db.conflict`; the load runs again later) instead of overwriting newer rows.
   */
  expectStateHash?: string;
  /** Only a verified reset may survive step 1 while the first signature is still pending. */
  priorReset?: string;
}

/** Opaque to owners: they pass it back to `rowMac` / `applyCovered`. */
export interface CoveredTicket {
  readonly epoch: number;
}

interface TicketState {
  epoch: number;
  priorHash: string;
  priorMac: string;
  next: Omit<StateRow, 'mac'>;
  nextHash: string;
  changes: Map<string, CoveredChangeInput['op']>;
  /** Canonical bytes of the rows signed with this ticket, remembered at the commit. */
  signed: Map<string, { table: string; key: string; canonical: Buffer }>;
  status: 'issued' | 'applied' | 'done';
  store: AnchorStore;
  release: () => void;
  cancel: CancelTimer;
}

function pendingAnchor(
  state: StateRow,
  pending: NonNullable<Anchor['pending']>,
  options: PrepareOptions,
): Anchor {
  return {
    v: 1,
    epoch: state.epoch,
    stateHash: stateHash(state),
    ...(options.fromLoad && options.priorReset ? { reset: options.priorReset } : {}),
    pending,
  };
}

export function createProtocol(deps: ProtocolDeps) {
  const tickets = new WeakMap<CoveredTicket, TicketState>();
  let chain: Promise<void> = Promise.resolve();
  let replaced = false;

  function acquire(): Promise<() => void> {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const ready = chain.then(() => release);
    chain = chain.then(() => held);
    let released = false;
    return ready.then(() => {
      if (replaced) {
        release();
        throw new KodaError('data.replaced');
      }
      return () => {
        if (released) return;
        released = true;
        release();
      };
    });
  }

  async function prepare(
    changes: readonly CoveredChangeInput[],
    options: PrepareOptions = {},
  ): Promise<CoveredTicket> {
    deps.keys.requireSigning();
    const release = await acquire();
    try {
      deps.keys.requireSigning(); // the vault may have locked while waiting
      const store = await deps.anchor();
      const state = readState(deps.db.conn);
      const snap = deps.trusted.get();
      if (
        options.fromLoad !== true &&
        snap?.mode === 'versions' &&
        (snap.hash !== stateHash(state) || !stateMacValid(state, deps.keys.keyFor))
      ) {
        // `guardrail_state` was changed outside this process since the load (adv-m3 tools #2):
        // never sign on top of it. The load judges it against the anchor; the owner retries.
        deps.onTamper();
        throw new KodaError('db.conflict', { detail: 'guardrail state changed outside the Core' });
      }
      if (options.expectStateHash !== undefined && options.expectStateHash !== stateHash(state)) {
        throw new KodaError('db.conflict', { detail: 'guardrail state moved during the load' });
      }
      const next = nextState(
        deps.registry,
        { ...state, epoch: options.verifiedEpoch ?? state.epoch },
        changes,
        options.replaceVersions === true,
      );
      const nextHash = stateHash(next);
      if (store.kind === 'bridge') {
        if (unconfirmedState(deps.db.conn) !== undefined) {
          deps.db.write((tx) => spoilUnconfirmed(tx.conn, deps.clock.now()));
        }
        await store.writeAsync(
          pendingAnchor(state, { epoch: next.epoch, stateHash: nextHash }, options),
        );
      }
      deps.faults.hit('rowMac.afterStep1');
      const ticket: CoveredTicket = { epoch: state.epoch };
      const ts: TicketState = {
        epoch: state.epoch,
        priorHash: stateHash(state),
        priorMac: state.mac,
        next,
        nextHash,
        changes: new Map(changes.map((c) => [`${c.table}\u0000${c.key}`, c.op])),
        signed: new Map(),
        status: 'issued',
        store,
        release,
        cancel: () => undefined,
      };
      ts.cancel = deps.clock.setTimer(UNUSED_TICKET_MS, () => {
        if (ts.status !== 'issued') return;
        ts.status = 'done';
        release();
      });
      tickets.set(ticket, ts);
      return ticket;
    } catch (error) {
      release();
      throw error;
    }
  }

  /**
   * WAL with `synchronous = NORMAL` may lose the last commits with the power (L02 §5.3), and the
   * Keychain keeps what it was told. So the commit reaches the disk before the anchor names it alone
   * (R5840): until then the anchor still names the state before, and both verify at the next load.
   */
  function onDisk(epoch: number): boolean {
    try {
      deps.db.writeDurable((tx) => writeMeta(tx.conn, SYNCED_META_KEY, epoch, deps.clock.now()));
      return true;
    } catch (error) {
      deps.logger.warn('anchor step 3 left for the next load', { error });
      return false;
    }
  }

  function finish(ts: TicketState, committed: boolean) {
    ts.status = 'done';
    if (!committed || ts.store.kind === 'meta') {
      if (committed) hitAfterStep2();
      ts.release();
      return;
    }
    hitAfterStep2();
    if (!onDisk(ts.next.epoch)) return ts.release();
    ts.store
      .writeAsync({ v: 1, epoch: ts.next.epoch, stateHash: ts.nextHash })
      .catch((error: unknown) => deps.logger.warn('anchor step 3 failed', { error }))
      .finally(ts.release);
  }

  const changes = (ts: TicketState) => [...ts.changes.entries()];

  /** At the commit: the signed rows' values become the reference; deleted keys are forgotten. */
  function remember(ts: TicketState, all: [string, CoveredChangeInput['op']][]) {
    for (const [id, op] of all) {
      const [table = '', key = ''] = id.split('\u0000');
      const signed = ts.signed.get(id);
      const entry = deps.registry.get(table);
      if (op === 'delete' || !signed || !entry) {
        deps.trusted.forget(table, key);
        continue;
      }
      const values = JSON.parse(signed.canonical.toString('utf8')) as CoveredValue[];
      deps.trusted.remember(
        table,
        key,
        Object.fromEntries(entry.columns.map((c, i) => [c, values[i] ?? null])),
      );
    }
  }

  function hitAfterStep2() {
    try {
      deps.faults.hit('rowMac.afterStep2');
    } catch (error) {
      deps.logger.warn('injected fault after step 2', { error });
    }
  }

  function stateOf(ticket: unknown): TicketState {
    const ts =
      typeof ticket === 'object' && ticket !== null
        ? tickets.get(ticket as CoveredTicket)
        : undefined;
    if (!ts) throw new KodaError('core.internal', { detail: 'not a covered-write ticket' });
    return ts;
  }

  /** Writes the next `guardrail_state` (and the off-macOS anchor) once per ticket. */
  function apply(tx: WriteTx, ticket: unknown): TicketState {
    const ts = stateOf(ticket);
    if (ts.status === 'applied') return ts;
    const current = readState(tx.conn);
    if (
      ts.status === 'done' ||
      current.epoch !== ts.epoch ||
      current.mac !== ts.priorMac ||
      stateHash(current) !== ts.priorHash
    ) {
      if (ts.status === 'issued') {
        ts.cancel();
        finish(ts, false);
        deps.onTamper();
      }
      throw new KodaError('db.conflict', { detail: 'guardrail state moved' });
    }
    const active = deps.keys.activeKey();
    writeState(tx.conn, { ...ts.next, mac: signState(active.id, rowMacKey(active.key), ts.next) });
    if (ts.store.kind === 'meta') {
      ts.store.writeTx(tx.conn, { v: 1, epoch: ts.next.epoch, stateHash: ts.nextHash }, active);
    }
    ts.status = 'applied';
    ts.cancel();
    let committed = false;
    tx.afterCommit(() => {
      committed = true;
      // Decisions verify rows against what this process signed, from the commit on.
      deps.trusted.fromState(ts.next);
      remember(ts, changes(ts));
    });
    deps.db.whenIdle(() => finish(ts, committed));
    return ts;
  }

  /** Signs one changed row at version `E+1` inside the owner's transaction. */
  function rowMac(table: string, key: string, canonical: Buffer, tx: WriteTx, ticket: unknown) {
    const ts = stateOf(ticket);
    const op = ts.changes.get(`${table}\u0000${key}`);
    if (op === undefined || op === 'delete') {
      throw new KodaError('core.internal', { detail: `row not announced: ${table}` });
    }
    apply(tx, ticket);
    ts.signed.set(`${table}\u0000${key}`, { table, key, canonical });
    const active = deps.keys.activeKey();
    return signRow(active.id, rowMacKey(active.key), table, key, ts.next.epoch, canonical);
  }

  return {
    prepare,
    rowMac,
    apply: (tx: WriteTx, ticket: unknown) => void apply(tx, ticket),
    anchorUnavailable,
    /** Replacing a key must wait for the previous anchor write and all outstanding tickets. */
    reserveRekey: acquire,
    /** No old writer may overwrite the pending reset once the swap marker exists. */
    async reserveReplacement() {
      const release = await acquire();
      return (committed: boolean) => {
        replaced ||= committed;
        release();
      };
    },
    async finishPending(store: AnchorStore, state: StateRow) {
      const release = await acquire();
      try {
        const hash = stateHash(state);
        if (stateHash(readState(deps.db.conn)) !== hash) return;
        await store.writeAsync({ v: 1, epoch: state.epoch, stateHash: hash });
      } finally {
        release();
      }
    },
  };
}

export type Protocol = ReturnType<typeof createProtocol>;

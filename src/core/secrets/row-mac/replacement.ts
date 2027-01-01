import type Database from 'better-sqlite3';
import { KodaError, type Clock } from '../../kernel';
import type { CoveredRows } from '../covered-rows';
import { isAnchorUnavailable, resolveAnchorStore, type AnchorStore } from './anchor';
import type { RestoredGrant, SecretsHostBridge } from '../ports';
import { reviewSameMachine, signSameMachine, type SigningKey } from './same-machine';
import { createCoveredSanitizer, resetUnsigned } from './sanitizer';
import { dataEpochOf } from './seal';
import { readState, stateHash } from './state';
import type { Anchor } from './types';

type ReadCurrent = <T>(fn: (conn: Database.Database) => T) => T | undefined;
type Reset = NonNullable<Anchor['pending']>;

// The import job must never retry a failed replacement without a new user confirmation.
const aborted = () =>
  new KodaError('vault.locked', {
    params: { reason: 'anchor_unavailable' },
    retryable: false,
  });

/** A previous commit may still be waiting for step 3. Preserve the slot the live DB relies on. */
export function activeSlot(anchor: Anchor, readCurrent: ReadCurrent): Anchor {
  const pending = anchor.pending;
  if (!pending) return anchor;
  const active = readCurrent(
    (conn) =>
      (pending.reset === undefined || pending.reset === dataEpochOf(conn)) &&
      pending.stateHash === stateHash(readState(conn)),
  );
  return active ? { v: 1, ...pending } : anchor;
}

/**
 * A reservation is scoped to one staged copy. The database transaction computes the digest.
 * Only after it commits may the bridge write the pending slot, with the current slot intact.
 */
export function replacementSeal(deps: {
  registry: CoveredRows;
  now(): number;
  store?: AnchorStore;
  readCurrent: ReadCurrent;
  finish(committed: boolean): void;
  /** The same-machine branch: what the person confirmed, and the key that signs now. */
  same?: { confirmed: readonly RestoredGrant[]; signing(): SigningKey } | undefined;
}) {
  let reset: Reset | undefined;
  const store = deps.store;
  const externalAnchor = (hash: string, dataEpoch: string) => {
    reset = { epoch: 0, stateHash: hash, reset: dataEpoch };
  };
  const branch = deps.same;
  const same = branch && {
    name: 'covered-rows',
    sanitize(conn: Database.Database) {
      const found = deps.readCurrent((current) =>
        reviewSameMachine(current, conn, deps.registry, branch.signing()),
      );
      const shown = new Set(branch.confirmed.map((grant) => grant.id));
      // Something changed while the dialog was open, or it is another file. Ask again.
      if (!found || found.some((grant) => !shown.has(grant.id))) throw new KodaError('db.conflict');
      return resetUnsigned(conn);
    },
    sign(conn: Database.Database) {
      const signing = branch.signing();
      const after = deps.readCurrent((current) => readState(current).epoch) ?? 0;
      const signed = signSameMachine(conn, deps.registry, signing, { after, at: deps.now() });
      if (store?.kind === 'bridge') reset = signed;
      else store?.writeTx(conn, { v: 1, ...signed }, signing);
    },
  };
  return {
    ...(same ??
      createCoveredSanitizer({
        registry: deps.registry,
        now: deps.now,
        ...(store?.kind === 'bridge' ? { externalAnchor } : {}),
      })),
    async stageAnchor(): Promise<void> {
      if (!reset || !store) return;
      const read = await store.read();
      if (read.status === 'unreadable') throw aborted();
      const prior: Anchor =
        read.status === 'ok'
          ? activeSlot(read.anchor, deps.readCurrent)
          : { v: 1, epoch: 0, stateHash: reset.stateHash };
      try {
        await store.writeAsync({ ...prior, pending: reset });
      } catch (error) {
        if (isAnchorUnavailable(error)) throw aborted();
        throw error;
      }
    },
    finish: deps.finish,
  };
}

/** The failed-start dialog runs before the vault opens, under the exclusive directory lock. */
export async function prepareBootSeal(deps: {
  registry: CoveredRows;
  readCurrent: ReadCurrent;
  platform: string;
  bridge: SecretsHostBridge;
  instanceId: string;
  clock: Clock;
}) {
  const store = await resolveAnchorStore({
    platform: deps.platform,
    bridge: deps.bridge,
    clock: deps.clock,
    instanceId: () => deps.instanceId,
    meta: undefined,
  });
  return replacementSeal({
    registry: deps.registry,
    now: () => deps.clock.now(),
    ...(store ? { store } : {}),
    readCurrent: deps.readCurrent,
    finish: () => undefined,
  });
}

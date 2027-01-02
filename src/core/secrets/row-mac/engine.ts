import type { Buffer } from 'node:buffer';
import type Database from 'better-sqlite3';
import type { VaultState } from '@koda/contracts/entities/vault';
import type { Principal } from '@koda/contracts/principal';
import type { ChangeFeed, Db, EventStore, WriteTx } from '../../db';
import { KodaError, type CancelTimer, type Clock, type Logger } from '../../kernel';
import { noFaults, type FaultPoints } from '../../kernel/faults';
import type { RandomBytes } from '../crypto';
import { canonicalRow, keyOf, type CoveredRows } from '../covered-rows';
import type { RestoredGrant, SecretRedactor, SecretsHostBridge } from '../ports';
import {
  anchorUnavailable,
  bridgeAnchor,
  instanceIdOf,
  metaAnchor,
  resolveAnchorStore,
  type AnchorStore,
} from './anchor';
import { createIntegrity, type ReviewInput } from './integrity';
import { createOverlay } from './overlay';
import { createProtocol, type CoveredTicket, type PrepareOptions } from './protocol';
import { createCoveredReader } from './reader';
import { rotateCovered, type RekeyRows, type RekeyTarget } from './rekey';
import { replacementSeal } from './replacement';
import { createReporter } from './report';
import { reviewSameMachine } from './same-machine';
import { createCoveredSanitizer } from './sanitizer';
import { sealOnce } from './seal-legacy';
import { createTrusted } from './trusted';
import type { CoveredChangeInput, CoveredValue, Row } from './types';
import { sealReset, type ResetSeal } from './vault-reset';

/**
 * Wires the row MAC (L03 §5.14): the anchor, the write protocol, the overlay, the one-time seal,
 * the load at every unlock and the integrity surface. Built by `createSecrets` over the vault's
 * keys; `vault.prepareCovered` / `rowMac` / `verifyRowMac` delegate here.
 */

export interface RowMacKeys {
  state(): VaultState;
  requireSigning(): void;
  activeKey(): { id: string; key: Buffer };
  keyFor(keyId: string): Buffer | undefined;
  onUnlocked(fn: () => void): () => void;
}

export interface RowMacDeps {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  logger: Logger;
  events: EventStore;
  redactor: SecretRedactor;
  registry: CoveredRows;
  keys: RowMacKeys;
  bridge: SecretsHostBridge;
  platform: string;
  random: RandomBytes;
  faults?: FaultPoints;
}

/** How long a narrowing written because main did not answer waits before the merge is retried. */
export const MERGE_RETRY_MS = 30_000;
/** How often an anchor that could not be read at the unlock is read again. */
const LATE_READS = 3;

export function createRowMac(deps: RowMacDeps) {
  const { db, clock, logger, registry, keys } = deps;
  const faults = deps.faults ?? noFaults;
  const meta = metaAnchor({ conn: db.conn, keyFor: keys.keyFor, random: deps.random });
  let resolved: Promise<AnchorStore> | undefined;
  const anchor = () =>
    (resolved ??= resolveAnchorStore({
      platform: deps.platform,
      bridge: deps.bridge,
      clock,
      meta,
      instanceId: () => instanceIdOf(db.conn),
    }));
  const trusted = createTrusted();
  let isStarted = false;
  // A row or state that fails verification after the load runs the load again, which resets and
  // reports it (L03 §5.14 item 2 "whenever verification fails later"; adv-m3 tools #2). At most
  // one load is queued at a time, and not more than once per second.
  let reloadQueued = false;
  let reloadTimer: CancelTimer | undefined;
  let suspect = false;
  let lastReload = Number.NEGATIVE_INFINITY;
  const reverify = () => {
    if (keys.state() !== 'unlocked' || !isStarted) return;
    // Every mode is capped at `ask` until the load has reset and reported what failed.
    suspect = true;
    if (reloadQueued || reloadTimer) return;
    const delay = lastReload + 1_000 - clock.now();
    if (delay > 0) {
      reloadTimer = clock.setTimer(delay, () => {
        reloadTimer = undefined;
        reverify();
      });
      return;
    }
    reloadQueued = true;
    lastReload = clock.now();
    void loadNow().then((status) => {
      reloadQueued = false;
      if (status === 'pending') reverify();
      else suspect = false;
    });
  };
  const protocol = createProtocol({
    db,
    clock,
    logger,
    faults,
    registry,
    keys,
    anchor,
    trusted,
    onTamper: reverify,
  });
  const reporter = createReporter({ events: deps.events, redactor: deps.redactor, logger });
  const publish = (tx: WriteTx) => {
    deps.feed.append(tx, [{ topic: 'guardrails', entityId: null, op: 'invalidate' }]);
  };
  const loadDeps = {
    db,
    clock,
    logger,
    registry,
    protocol,
    reporter,
    keyFor: keys.keyFor,
    anchor,
    publish,
    trusted,
  };
  const integrity = createIntegrity({
    ...loadDeps,
    onUnverified: reverify,
    vaultState: keys.state,
    requireSigning: keys.requireSigning,
    confirm: async (titleKey, detailKey, params) =>
      (await deps.bridge.call('os.confirm', { titleKey, detailKey, params })).confirmed,
  });
  const overlay = createOverlay({ registry, now: () => clock.now() });

  // Started by compose once every owner has registered (`start`): the one-time seal, then the
  // load at every unlock.
  let begin!: () => void;
  const started = new Promise<void>((resolve) => (begin = resolve));
  const ready = started
    .then(() => sealOnce({ db, clock, logger, faults, registry, anchor }))
    .then(
      () => undefined,
      (error: unknown) => logger.error('covered-row seal failed', { error }),
    );
  const loadNow = () => ready.then(() => integrity.load());
  let unlockLoad = Promise.resolve();
  let retry: CancelTimer | undefined;
  let lateReads = 0;
  /** Main may answer late, behind a question of the Keychain: look again before asking a person. */
  async function loadAgain(): Promise<void> {
    const status = await loadNow();
    if (status !== 'anchor_unconfirmed' || (await anchor()).kind !== 'bridge') return;
    if (lateReads >= LATE_READS || !isStarted) return;
    lateReads += 1;
    retry ??= clock.setTimer(MERGE_RETRY_MS, () => {
      retry = undefined;
      void loadAgain();
    });
  }
  function verifyUnlock() {
    lateReads = 0;
    unlockLoad = loadAgain();
  }

  return {
    registry,
    /** Runs the one-time seal and arms the load at every unlock; call once, after registering. */
    start(): Promise<void> {
      if (!isStarted) {
        isStarted = true;
        keys.onUnlocked(verifyUnlock);
        if (keys.state() === 'unlocked') verifyUnlock();
        begin();
      }
      return ready;
    },
    /** Resolves once the one-time seal has run (after `start`). */
    ready: () => ready,
    unlockLoad: () => unlockLoad,
    integrity,
    reader: createCoveredReader({
      db,
      registry,
      integrity,
      trusted,
      keyFor: keys.keyFor,
      vaultState: keys.state,
      onUnverified: reverify,
      suspect: () => suspect,
    }),
    sanitizer: createCoveredSanitizer({ registry, now: () => clock.now() }),
    /** What `backup` allows and this database does not. Undefined: a foreign restore (AC 39). */
    reviewRestore(backup: Database.Database): RestoredGrant[] | undefined {
      if (keys.state() !== 'unlocked' || integrity.capped()) return undefined;
      return reviewSameMachine(db.conn, backup, registry, keys.activeKey());
    },
    async prepareReplacement(instanceId: string, confirmed?: readonly RestoredGrant[]) {
      await ready;
      const store = await anchor();
      const external = store.kind === 'bridge';
      return replacementSeal({
        registry,
        now: () => clock.now(),
        readCurrent: (fn) => fn(db.conn),
        // Bind both bridge calls to the id written to the new database.
        store: external
          ? bridgeAnchor({ bridge: deps.bridge, clock, instanceId: () => instanceId })
          : store,
        same: confirmed && {
          confirmed,
          signing() {
            keys.requireSigning();
            return keys.activeKey();
          },
        },
        finish: external ? await protocol.reserveReplacement() : () => undefined,
      });
    },
    load: loadNow,
    async rekey(target: RekeyTarget, work: (rows: RekeyRows) => number) {
      // Repair tampering under the previous key using the ordinary reset and review policy.
      const status = await loadNow();
      if (status === 'pending' || status === 'anchor_unconfirmed') throw anchorUnavailable();
      try {
        return await rotateCovered(loadDeps, target, work);
      } catch (error) {
        if (error instanceof KodaError && error.code === 'db.conflict') reverify();
        throw error;
      }
    },

    /** Waits for the boot seal, then write-protocol step 1 (L03 §3.1). */
    prepareCovered: (changes: readonly CoveredChangeInput[], options?: PrepareOptions) =>
      ready.then(() => protocol.prepare(changes, options)),
    rowMac: protocol.rowMac,
    applyCovered: (tx: WriteTx, ticket: unknown) => protocol.apply(tx, ticket),
    /**
     * The MAC verifies **and** its version is the one this process verified or signed for the key
     * (adv-m3 tools #2): a copied old signed row or a row changed after the load is refused, and
     * the load runs again to reset and report it. Before the first load nothing verifies.
     */
    verifyRowMac(table: string, key: string, canonical: Buffer, mac: string): boolean {
      if (keys.state() !== 'unlocked' || integrity.status() === 'pending') return false;
      const ok = trusted.verify(table, key, canonical, mac, keys.keyFor);
      if (!ok) reverify();
      return ok;
    },
    /** Signs a full registered row (owners that hold the row rather than canonical bytes). */
    signRow(tx: WriteTx, ticket: CoveredTicket, table: string, row: Row): string {
      const entry = registry.get(table);
      if (!entry) throw new KodaError('core.internal', { detail: `not a covered table: ${table}` });
      return protocol.rowMac(table, keyOf(entry, row), canonicalRow(entry, row), tx, ticket);
    },

    narrow(
      tx: WriteTx,
      table: string,
      key: string,
      column: string,
      value: CoveredValue,
      by: Principal,
    ) {
      overlay.narrow(tx.conn, table, key, column, value, by);
    },
    revoke(tx: WriteTx, table: string, key: string, by: Principal) {
      overlay.revoke(tx.conn, table, key, by);
    },
    /** After an overlay write caused by an anchor timeout: try the merge again later. */
    requestMerge() {
      retry ??= clock.setTimer(MERGE_RETRY_MS, () => {
        retry = undefined;
        void loadNow();
      });
    },

    review: (input: ReviewInput) => integrity.review(input),

    /** The sealing step of `vault.reset` (L03 §5.2, §5.14). */
    async sealForReset(): Promise<ResetSeal> {
      const reserve = () => protocol.reserveRekey();
      const seal = await sealReset({ db, clock, logger, faults, registry, anchor, reserve });
      return {
        apply(conn) {
          seal.apply(conn);
          trusted.clear();
        },
        done: seal.done,
      };
    },
    close() {
      isStarted = false;
      reloadTimer?.();
      retry?.();
    },
  };
}

export type RowMac = ReturnType<typeof createRowMac>;

import { parseEventPayload } from '@koda/contracts/events';
import {
  GuardrailsStateSchema,
  type GuardrailLimits,
  type GuardrailsState,
} from '@koda/contracts/entities/guardrails';
import type { Principal } from '@koda/contracts/principal';
import { PrincipalSchema } from '@koda/contracts/schemas/principal';
import type { ChangeFeed, Db, EventStore, JsonValue, WriteTx } from '../../db';
import { KodaError, isKodaError, toIso, type Clock, type Logger } from '../../kernel';
import { createNarrowings, type CoveredWrites, type VaultGate } from './covered';
import type {
  InFlightWork,
  IntegrityStates,
  KillSwitchApprovals,
  KillSwitchRuns,
  SandboxStates,
} from './ports';

/**
 * The kill switch (L09 §4.2, §5.16). Engaging takes effect at once and never fails: the
 * in-memory flag flips first (so `decide` step 0 denies `killed`), then one transaction cancels
 * pending approvals (every kind but `outcome_unknown`), pauses every run (S, L06 rows 19/19a) and
 * records the engagement as a narrowing in `guardrail_narrowings`; work in flight is aborted after
 * the commit. When the vault is `unlocked` the narrowing is then folded into the signed
 * `guardrail_state` row (L03 §5.14 item 1); while locked it stays an overlay row and M merges it
 * at unlock (AC 67). Releasing is a widening: `local-desktop` only (RPC metadata), the vault must
 * be `unlocked`, and it resumes nothing (AC 32).
 */

const STATE_TABLE = 'guardrail_state';
const STATE_KEY = '1';
const COL = 'kill_engaged';

export interface KillSwitchDeps {
  db: Db;
  feed: ChangeFeed;
  events: EventStore;
  clock: Clock;
  logger: Logger;
  covered: CoveredWrites;
  vault: VaultGate;
  runs: KillSwitchRuns;
  approvals: KillSwitchApprovals;
  inFlight: InFlightWork;
  sandbox: SandboxStates;
  /** M's integrity block; absent until M lands (then read from `guardrail_state` only). */
  integrity: IntegrityStates | undefined;
  limits(): GuardrailLimits;
}

export interface KillSwitchService {
  isEngaged(): boolean;
  engage(p: Principal): Promise<{ value: GuardrailsState; changeSeq: number }>;
  /**
   * An engage that was asked while the release is being signed wins, and the answer says so
   * (R5754). `may` is asked in the transaction of the release. Without its yes the switch stays
   * engaged.
   */
  release(
    p: Principal,
    may?: (tx: WriteTx) => boolean,
  ): Promise<{ value: GuardrailsState; changeSeq: number }>;
  /** `guardrails.state` (§3.1). */
  state(): GuardrailsState;
  /**
   * The vault became `unlocked`: an engagement recorded as a narrowing while locked is folded
   * into the signed row (L03 §5.14 item 1, AC 67). M calls it after its own merge, or compose on
   * `vault.unlocked`; a no-op when nothing is pending.
   */
  onVaultUnlocked(): Promise<void>;
  /** Called after every engage and release (status stream, tray); returns the unsubscribe. */
  subscribe(listener: (engaged: boolean) => void): () => void;
  /** Told of everybody who engages it, also while it is engaged, and before anything else. */
  onAsked(listener: (by: Principal) => void): void;
  /** A release here also ends the switches that hosts have of their own (L24b §5.26). */
  reach(hosts: SwitchesElsewhere): void;
}
export interface SwitchesElsewhere {
  /** One of them says that its own is on. */
  engaged(): boolean;
  release(): void;
}

interface StateRow {
  kill_engaged: number;
  engaged_at: number | null;
  engaged_by: string | null;
  epoch: number;
  review_pending: number;
}

export function createKillSwitch(deps: KillSwitchDeps): KillSwitchService {
  const narrowings = createNarrowings(deps.db);
  const rowStmt = deps.db.conn.prepare(
    'select kill_engaged, engaged_at, engaged_by, epoch, review_pending from guardrail_state where id = 1',
  );
  // A deleted singleton remains readable until the integrity service recreates it. On cold
  // start no in-memory switch state survives, so missing state starts engaged.
  const row = (): StateRow =>
    (rowStmt.get() as StateRow | undefined) ?? {
      kill_engaged: 1,
      engaged_at: 0,
      engaged_by: 'system',
      epoch: 0,
      review_pending: 1,
    };
  const overlay = () =>
    narrowings.of(STATE_TABLE, STATE_KEY).find((n) => n.col === COL && n.value === 1);
  let engaged = row().kill_engaged === 1 || overlay() !== undefined;
  /** The engagement is in the database (signed row or overlay); retried until it is. */
  let persisted = engaged;
  /** How often somebody asked for it. A release goes only as far as the last ask that it saw. */
  let asks = 0;
  /** Releases that are being signed. None of them says yet whether it will count. */
  let releasing = 0;
  const listeners = new Set<(engaged: boolean) => void>();
  const askers = new Set<(by: Principal) => void>();
  let elsewhere: SwitchesElsewhere | undefined;

  const notify = () => {
    for (const listener of [...listeners]) {
      try {
        listener(engaged);
      } catch (error) {
        deps.logger.error('kill switch listener failed', { error });
      }
    }
  };
  const record = (
    tx: WriteTx,
    name: 'guardrails.kill_engaged' | 'guardrails.kill_released',
    by: Principal,
  ) => {
    const parsed = parseEventPayload(name, { by, epoch: row().epoch });
    if (!parsed.success) throw new KodaError('core.internal', { detail: `invalid ${name}` });
    deps.events.append(tx, {
      name,
      principal: by,
      payload: parsed.data as Record<string, JsonValue>,
      entityKind: 'guardrails',
      entityId: 'kill-switch',
    });
    return deps.feed.append(tx, [{ topic: 'guardrails', entityId: null, op: 'invalidate' }]);
  };

  /** Parsed with the rest of the state below (`engagedBy` is a stored principal string). */
  const killSwitch = (): {
    engaged: boolean;
    engagedAt: string | null;
    engagedBy: string | null;
  } => {
    const stored = row();
    if (stored.kill_engaged === 1) {
      return {
        engaged,
        engagedAt: stored.engaged_at === null ? null : toIso(stored.engaged_at),
        engagedBy: stored.engaged_by,
      };
    }
    const n = overlay();
    return {
      engaged,
      engagedAt: n ? toIso(n.at) : null,
      engagedBy: n ? n.by : null,
    };
  };
  const state = (): GuardrailsState =>
    GuardrailsStateSchema.parse({
      killSwitch: killSwitch(),
      sandbox: deps.sandbox.list(),
      limits: deps.limits(),
      integrity: deps.integrity?.state() ?? {
        reviewPending: row().review_pending === 1,
        resets: [],
        anchorUnconfirmed: null,
      },
    });

  /** Folds the overlay into the signed row when the vault can sign (never fails the engage). */
  const sign = async (at: number, by: Principal): Promise<void> => {
    if (!deps.vault.unlocked()) return;
    try {
      const values = { kill_engaged: 1, engaged_at: at, engaged_by: by };
      const ticket = await deps.covered.prepare([
        { table: STATE_TABLE, key: STATE_KEY, op: 'update', values },
      ]);
      deps.db.write((tx) => {
        // A release that was asked later is through already.
        if (!overlay() && row().kill_engaged === 0) return;
        tx.conn
          .prepare(
            'update guardrail_state set kill_engaged = 1, engaged_at = ?, engaged_by = ?, mac = ? where id = 1',
          )
          .run(at, by, ticket.sign(STATE_TABLE, STATE_KEY, values, tx));
        narrowings.clear(tx, STATE_TABLE, STATE_KEY, COL);
      });
    } catch (error) {
      if (!(isKodaError(error) && error.code === 'vault.locked')) {
        deps.logger.warn('kill switch kept as a narrowing', { error });
      }
    }
  };

  async function releaseSigned(
    p: Principal,
    may: (tx: WriteTx) => boolean,
  ): Promise<number | undefined> {
    if (!deps.vault.unlocked()) throw new KodaError('vault.locked');
    const seen = asks;
    const values = { kill_engaged: 0, engaged_at: null, engaged_by: null };
    const ticket = await deps.covered.prepare([
      { table: STATE_TABLE, key: STATE_KEY, op: 'update', values },
    ]);
    const changeSeq = deps.db.write((tx) => {
      if (asks !== seen || !may(tx)) return undefined;
      tx.conn
        .prepare(
          'update guardrail_state set kill_engaged = 0, engaged_at = null, engaged_by = null, mac = ? where id = 1',
        )
        .run(ticket.sign(STATE_TABLE, STATE_KEY, values, tx));
      narrowings.clear(tx, STATE_TABLE, STATE_KEY, COL);
      return record(tx, 'guardrails.kill_released', p);
    });
    // In the same turn as the commit: an engage that comes next must not take it for engaged.
    if (changeSeq !== undefined) engaged = persisted = false;
    return changeSeq;
  }

  return {
    isEngaged: () => engaged,
    async engage(p) {
      asks += 1;
      for (const asked of askers) {
        try {
          asked(p);
        } catch (error) {
          deps.logger.error('who engages the kill switch was not noted', { error });
        }
      }
      // While a release is being signed this one takes its place, with everything that belongs to it.
      if (engaged && persisted && releasing === 0) {
        notify();
        return { value: state(), changeSeq: deps.feed.head() };
      }
      // The in-memory flag denies every new call at once; the write and the aborts follow. A
      // failed write never leaves work running or the next engage a no-op (adv-m3 #12).
      engaged = true;
      const at = deps.clock.now();
      let changeSeq = deps.feed.head();
      try {
        changeSeq = deps.db.write((tx) => {
          deps.approvals.cancel({ all: true }, 'kill_switch', tx);
          deps.runs.pauseAll(tx);
          narrowings.add(tx, {
            tbl: STATE_TABLE,
            rowKey: STATE_KEY,
            col: COL,
            value: 1,
            at,
            by: p,
          });
          return record(tx, 'guardrails.kill_engaged', p);
        });
        persisted = true;
      } catch (error) {
        deps.logger.error('kill switch not persisted; the next engage writes it again', { error });
      } finally {
        try {
          deps.inFlight.abortAll();
        } catch (error) {
          deps.logger.error('kill switch abort failed', { error });
        }
        notify();
      }
      if (persisted) {
        const signed = sign(at, p);
        // The ticket of a release that lost is given back late, and the narrowing counts until then.
        if (releasing === 0) await signed;
      }
      return { value: state(), changeSeq };
    },
    async release(p, may = () => true) {
      if (!engaged && !elsewhere?.engaged()) return { value: state(), changeSeq: deps.feed.head() };
      releasing += 1;
      const changeSeq = await releaseSigned(p, may).finally(() => (releasing -= 1));
      if (changeSeq === undefined) return { value: state(), changeSeq: deps.feed.head() };
      elsewhere?.release();
      notify();
      return { value: state(), changeSeq };
    },
    state,
    async onVaultUnlocked() {
      const n = overlay();
      if (!n || row().kill_engaged === 1) return;
      const by = PrincipalSchema.safeParse(n.by);
      await sign(n.at, by.success ? by.data : 'system');
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onAsked: (listener) => void askers.add(listener),
    reach: (hosts) => void (elsewhere = hosts),
  };
}

import type { VaultState } from '@koda/contracts/entities/vault';
import { KodaError } from '../../kernel';
import { classify, unexpectedAbsence } from './classify';
import { executePlan, runLoad, type LoadDeps, type LoadStatus } from './load';
import { applyOverlay, readOverlay } from './overlay';
import { buildPlan, type Plan } from './plan';
import {
  RESETS_META_KEY,
  UNCONFIRMED_META_KEY,
  listedResets,
  unconfirmedRows,
  writeMeta,
} from './report';
import { STATE_TABLE, readState, stateHash, stateMacValid } from './state';
import type { Row } from './types';

/**
 * The integrity surface (L09 §5.19, §3.1 `guardrails.state.integrity`, core5#10) and
 * `guardrails.reviewIntegrity`. Every effective mode is capped at `ask` while the vault is not
 * unlocked, until the first load has verified the rows, while a review is pending and while the
 * anchor is unconfirmed. Review clears the cap and never re-signs a found value; "Confirm these
 * permissions" writes a new anchor at the current epoch.
 */

export interface IntegrityView {
  reviewPending: boolean;
  resets: { table: string; id: string; cause: string }[];
  anchorUnconfirmed: { table: string; id: string }[] | null;
}

export interface IntegrityDeps extends LoadDeps {
  onUnverified(): void;
  vaultState(): VaultState;
  requireSigning(): void;
  /** Main's native confirm (`os.confirm`); true only on Yes. */
  confirm(titleKey: string, detailKey: string, params: Record<string, number>): Promise<boolean>;
}

export type ReviewInput = { reviewed: true } | { confirmAnchor: true };

export function createIntegrity(deps: IntegrityDeps) {
  let status: LoadStatus | 'pending' = 'pending';
  let tail: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn);
    tail = run.catch(() => undefined);
    return run;
  };

  /**
   * `guardrail_state` as decisions read it: narrowed by its overlay rows and by the state this
   * process verified or signed last, so clearing `review_pending` on disk lifts no cap.
   */
  function effectiveState(): Row {
    const state = readState(deps.db.conn);
    const row = { kill_engaged: state.kill_engaged, review_pending: state.review_pending } as Row;
    const narrowed =
      applyOverlay(deps.registry, readOverlay(deps.db.conn), STATE_TABLE, '1', row) ?? row;
    const snap = deps.trusted.get();
    if (snap?.mode !== 'versions') return narrowed;
    if (
      deps.vaultState() === 'unlocked' &&
      (snap.hash !== stateHash(state) ||
        !stateMacValid(state, deps.keyFor) ||
        unexpectedAbsence(deps.db.conn, deps.registry, snap.versions))
    ) {
      deps.onUnverified();
      return { ...narrowed, review_pending: 1 };
    }
    const either = (a: unknown, b: number) => (a === 1 || b === 1 ? 1 : 0);
    return {
      kill_engaged: either(narrowed.kill_engaged, snap.state.kill_engaged),
      review_pending: either(narrowed.review_pending, snap.state.review_pending),
    };
  }

  function view(): IntegrityView {
    return {
      reviewPending: effectiveState().review_pending === 1,
      resets: listedResets(deps.db.conn).map(({ table, id, cause }) => ({ table, id, cause })),
      anchorUnconfirmed: unconfirmedRows(deps.db.conn),
    };
  }

  /** The load of L03 §5.14: at every unlock and on demand (overlay merge after a timeout). */
  function load(): Promise<LoadStatus | 'pending'> {
    return serial(async () => {
      if (deps.vaultState() !== 'unlocked') return status;
      try {
        status = await runLoad(deps);
      } catch (error) {
        deps.logger.warn('covered-row load deferred', { error });
        return 'pending';
      }
      return status;
    });
  }

  function capped(): boolean {
    if (deps.vaultState() !== 'unlocked') return true;
    if (status === 'pending' || status === 'anchor_unconfirmed') return true;
    const v = view();
    return v.reviewPending || v.anchorUnconfirmed !== null;
  }

  async function markReviewed() {
    const state = readState(deps.db.conn);
    const plan: Plan = {
      ops: [],
      resets: [],
      overlayIds: [],
      state: { ...state, review_pending: 0 },
      replaceVersions: false,
    };
    await executePlan(deps, plan, (tx) =>
      writeMeta(tx.conn, RESETS_META_KEY, undefined, deps.clock.now()),
    );
  }

  async function confirmAnchor() {
    const rows = unconfirmedRows(deps.db.conn);
    if (rows === null) return;
    const yes = await deps.confirm(
      'guardrails.anchor_unconfirmed.title',
      'guardrails.anchor_unconfirmed.stricter_removed',
      { count: rows.length },
    );
    if (!yes) throw new KodaError('rpc.cancelled');
    const state = readState(deps.db.conn);
    // An `unsigned` state is processed as the reset case; a state whose MAC verifies keeps its
    // rows' MACs; any other state is a full failure (adv-m3 tools #12): its `row_versions` and
    // values were written without the key and are never signed as found.
    const judgement =
      state.mac === 'unsigned'
        ? ({ mode: 'reset_case' } as const)
        : stateMacValid(state, deps.keyFor)
          ? ({ mode: 'mac_only' } as const)
          : ({ mode: 'full_failure' } as const);
    const findings = classify(deps.db.conn, deps.registry, judgement, [], deps.keyFor);
    const plan = buildPlan({
      registry: deps.registry,
      judgement,
      findings,
      overlay: [],
      state,
      merge: false,
      known: deps.trusted.known,
    });
    // Rows that verify by MAC keep their recorded versions: carry them into the new anchor.
    await executePlan(
      deps,
      plan,
      (tx) => writeMeta(tx.conn, UNCONFIRMED_META_KEY, undefined, deps.clock.now()),
      true,
    );
    status = 'verified';
  }

  return {
    load,
    view,
    capped,
    status: () => status,
    /** `guardrails.reviewIntegrity` (local-desktop; `vault.locked` while not unlocked). */
    review(input: ReviewInput): Promise<void> {
      // The contract lists `vault.locked` for every vault state other than `unlocked`.
      if (deps.vaultState() !== 'unlocked') return Promise.reject(new KodaError('vault.locked'));
      deps.requireSigning();
      return serial(() => ('confirmAnchor' in input ? confirmAnchor() : markReviewed()));
    },
  };
}

export type Integrity = ReturnType<typeof createIntegrity>;

import type { HoldReason } from '@koda/contracts/entities/session';
import type { Db } from '../../db';
import { KodaError, isKodaError, type Logger } from '../../kernel';
import { requireRun } from '../runs/rows';
import type { RunTransitions } from '../runs/ports';
import type { StepOutcome } from './model-step';
import type { RoutedModel, RunnerCommits, RunnerRouting } from './ports';

/**
 * How a run leaves `running` after a failure (L06 rows 26, 27, 31; §6.3): a usage or rate limit
 * holds it `usage-limit` with `hold_until` = the provider's reset (row 27), a condition of §4.2
 * holds it at the step boundary (row 31: a locked vault → `credentials`, an unreachable provider →
 * `offline`, a full disk → `storage`), anything else fails it (row 26). When recording that itself
 * fails (adv-m3 engine #12) a full disk becomes `held(storage)`, another write error `failed`; if
 * even that cannot be written, the run is kept in memory and its hold written with the next
 * successful commit (§4.2, "When the append that would record `held(storage)` itself fails").
 */

type Failed = Extract<StepOutcome, { kind: 'failed' }>;

const USAGE_LIMIT_CODES: ReadonlySet<string> = new Set([
  'provider.usage_limit',
  'provider.billing',
  'provider.rate_limited',
]);

export function noteCredentialLimit(
  routing: RunnerRouting,
  model: RoutedModel,
  failure: Failed,
): number | null {
  const { error, cliAttempt, resetAt } = failure;
  if (USAGE_LIMIT_CODES.has(error.code) || (error.retryable && resetAt !== null)) {
    // A remote turn can run under a different login from the one selected locally.
    const account = cliAttempt ? { ...model, credentialId: cliAttempt.credentialId } : model;
    failure.resetAt = routing.limit(account, error.code, resetAt);
    return failure.resetAt;
  }
  return null;
}

/** L06 §5.8. A permission callback can commit a call without an item in the CLI stream. */
export function preventCliReplay(db: Db, runId: string, failure: Failed) {
  const attempt = failure.cliAttempt;
  if (!attempt) return;
  // The driver leaves a blocking approval or an existing hold in charge of the next transition.
  if (requireRun(db, runId).status !== 'running') return failure;
  const executed =
    attempt.fileChanged ||
    db.conn
      .prepare(
        `select 1 from steps s join tool_calls c on c.step_id = s.id
       where s.run_id = ? and s.ord > (select ord from steps where id = ?)
         and c.started_at is not null and c.status not in ('denied', 'skipped')
         and exists (select 1 from json_each(c.classes) where value <> 'read')
       limit 1`,
      )
      .get(runId, attempt.stepId);
  if (executed)
    return { kind: 'failed' as const, error: new KodaError('run.interrupted'), resetAt: null };
}

const CONDITIONS: Readonly<Record<string, HoldReason>> = {
  'vault.locked': 'credentials',
  'provider.auth_failed': 'credentials',
  'provider.unreachable': 'offline',
  'provider.local_unreachable': 'offline',
  // L06 §4.2: the run goes on when its host is back.
  'host.offline': 'offline',
  'host.unreachable': 'offline',
  'storage.disk_full': 'storage',
};

export interface FailureDeps {
  transitions: RunTransitions;
  commits: RunnerCommits;
  /** L04 `limitResetAt` of the run's credential, when the provider gave no reset hint. */
  resetAt?: ((runId: string) => number | null) | undefined;
  /** What a person calls the connection of the run: a failure of its vendor says whose it is. */
  provider?: ((runId: string) => string | undefined) | undefined;
  logger?: Logger | undefined;
}

export function createFailures(deps: FailureDeps) {
  const { transitions } = deps;
  /** Runs whose `held(storage)` could not be written yet. */
  const unwritten = new Set<string>();

  const flush = () => {
    for (const runId of [...unwritten]) {
      try {
        transitions.apply(runId, 'condition', 'system', { holdReason: 'storage' });
        unwritten.delete(runId);
      } catch {
        return;
      }
    }
  };
  const off = deps.commits.onCommit(() => {
    if (unwritten.size > 0) flush();
  });

  function paramsOf(runId: string, { code, messageRef: { params } }: KodaError) {
    const provider = code.startsWith('provider.') ? deps.provider?.(runId) : undefined;
    return provider === undefined ? params : { provider, ...params };
  }

  /** Writes the state a failure leads to; `finish` completes the run's message. */
  function record(
    runId: string,
    error: unknown,
    holdUntil: number | null,
    finish: (status: 'stopped' | 'failed') => void,
  ): void {
    const failure = isKodaError(error)
      ? error
      : new KodaError('core.internal', { detail: 'run driver failed' });
    try {
      if (USAGE_LIMIT_CODES.has(failure.code)) {
        finish('stopped');
        const until = holdUntil ?? deps.resetAt?.(runId) ?? null;
        transitions.apply(runId, 'usage_limit', 'system', { holdUntil: until });
        return;
      }
      const condition = CONDITIONS[failure.code];
      if (condition) {
        finish('stopped');
        transitions.apply(runId, 'condition', 'system', { holdReason: condition });
        return;
      }
      const params = paramsOf(runId, failure);
      transitions.apply(runId, 'error', 'system', {
        errorCode: failure.code,
        ...(params ? { errorParams: params } : {}),
      });
      // The move ended the answer in its own transaction, with the reason (`failed.ts`).
      finish('failed');
    } catch (writeError) {
      recordWriteFailure(runId, writeError);
    }
  }

  function recordWriteFailure(runId: string, error: unknown): void {
    const disk = isKodaError(error) && error.code === 'storage.disk_full';
    try {
      if (disk) transitions.apply(runId, 'condition', 'system', { holdReason: 'storage' });
      else transitions.apply(runId, 'error', 'system', { errorCode: 'db.write_failed' });
    } catch (again) {
      deps.logger?.error('run state not recorded', { runId, error: again });
      // Written with the next successful commit; a Core that stops first finds the run
      // `running` of another boot (row 33).
      unwritten.add(runId);
    }
  }

  return { record, close: off };
}

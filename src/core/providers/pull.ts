import * as z from 'zod';
import type { JobSnapshot } from '@koda/contracts/entities/storage';
import type { PullFrameSchema } from '@koda/contracts/rpc/providers';
import type { CommandResult } from '../db';
import { KodaError, isKodaError } from '../kernel';
import { requireConnection } from './connections';
import type { ProvidersContext } from './context';
import { syncModels, targetOf } from './sync';

/**
 * "Pull a model" (L04 §5.7, Ollama only): a durable `jobs` job, one at a time per connection
 * (dedup key), relayed on `providers.pullProgress`; a successful pull runs a model sync.
 */

export const PULL_JOB = 'providers.pull';
export type PullFrame = z.input<typeof PullFrameSchema>;
const PayloadSchema = z.strictObject({
  connectionId: z.string().min(1),
  slug: z.string().min(1).max(200),
});

export function pullModel(
  ctx: ProvidersContext,
  input: { connectionId: string; slug: string },
): CommandResult<{ jobId: string }> {
  const row = requireConnection(ctx, input.connectionId);
  const def =
    row.default_credential_id === null
      ? undefined
      : ctx.store.credential(row.default_credential_id);
  if (row.brand !== 'ollama' || def?.kind !== 'local') throw new KodaError('provider.not_local');
  return ctx.db.write((tx) => {
    const job = ctx.jobs.enqueue(
      {
        kind: PULL_JOB,
        payload: { connectionId: row.id, slug: input.slug },
        dedupKey: `${PULL_JOB}:${row.id}`,
        maxAttempts: 1,
      },
      tx,
    );
    tx.afterCommit(() => ctx.jobs.poke());
    return { value: { jobId: job.id }, changeSeq: ctx.feed.head() };
  });
}

/** Cancels pulls: one job (the user's cancel) or every running one (`core.stopping`). */
export interface PullControl {
  /** Cancels a queued or running pull; `false` when the job is not a live pull. */
  cancel(jobId: string): boolean;
  /** Aborts every running pull (the Core is stopping; their leases are recovered at boot). */
  abortAll(): void;
}

/**
 * Registers the job handler (compose, before the runner drains). A running pull is aborted when
 * its job is cancelled (storage marks it `cancelled`; the handler sees the change) and when the
 * module stops; either way the request and its progress stream are closed at once (L04 §5.7).
 */
export function registerPullJob(ctx: ProvidersContext): PullControl {
  const running = new Map<string, AbortController>();
  ctx.jobs.onChange((id) => {
    if (ctx.jobs.snapshot(id)?.status === 'cancelled') running.get(id)?.abort();
  });
  ctx.jobs.register(PULL_JOB, async (job, jobCtx) => {
    const payload = PayloadSchema.parse(job.payload);
    const row = requireConnection(ctx, payload.connectionId);
    const abort = new AbortController();
    running.set(job.id, abort);
    try {
      await ctx.net.pull(
        targetOf(ctx, row),
        payload.slug,
        (report) =>
          jobCtx.setProgress({
            done: Math.max(0, Math.floor(report.completedBytes)),
            total: report.totalBytes === null ? null : Math.max(0, Math.floor(report.totalBytes)),
            phase: 'pulling',
          }),
        abort.signal,
      );
    } catch (error) {
      // Cancelled by the user: the job already says so, nothing to report.
      if (abort.signal.aborted && ctx.jobs.snapshot(job.id)?.status === 'cancelled') return;
      throw isKodaError(error) && error.code === 'provider.pull_failed'
        ? error
        : new KodaError('provider.pull_failed', {
            cause: { code: isKodaError(error) ? error.code : 'core.internal' },
          });
    } finally {
      running.delete(job.id);
    }
    await syncModels(ctx, row.id, 'system');
  });
  return {
    cancel(jobId) {
      const job = ctx.jobs.get(jobId);
      const status = ctx.jobs.snapshot(jobId)?.status;
      if (!job || job.kind !== PULL_JOB || (status !== 'queued' && status !== 'leased'))
        return false;
      ctx.jobs.cancel(jobId);
      running.get(jobId)?.abort();
      return true;
    },
    abortAll() {
      for (const controller of running.values()) controller.abort();
    },
  };
}

const STATUS: Record<
  JobSnapshot['status'],
  'queued' | 'running' | 'done' | 'failed' | 'cancelled'
> = {
  queued: 'queued',
  leased: 'running',
  done: 'done',
  failed: 'failed',
  dead: 'failed',
  cancelled: 'cancelled',
};

function progressOf(snapshot: JobSnapshot) {
  return {
    status: STATUS[snapshot.status],
    completedBytes: snapshot.progress?.done ?? 0,
    totalBytes: snapshot.progress?.total ?? null,
    ...(snapshot.error ? { error: snapshot.error } : {}),
  };
}

const terminal = (s: JobSnapshot) => ['done', 'failed', 'dead', 'cancelled'].includes(s.status);

/**
 * `providers.pullProgress`: a `snapshot` frame now and after every change of the job, then `end`
 * (`completed`). Fails `rpc.not_found` for an unknown job or one that is not a pull.
 */
export async function* pullProgress(
  ctx: ProvidersContext,
  jobId: string,
  signal: AbortSignal | undefined,
): AsyncGenerator<PullFrame> {
  const job = ctx.jobs.get(jobId);
  const first = ctx.jobs.snapshot(jobId);
  if (!job || job.kind !== PULL_JOB || !first)
    throw new KodaError('rpc.not_found', { detail: 'job' });
  let pending = false;
  let wake: (() => void) | undefined;
  const off = ctx.jobs.onChange((id) => {
    if (id !== jobId) return;
    pending = true;
    wake?.();
  });
  const onAbort = () => wake?.();
  signal?.addEventListener('abort', onAbort);
  try {
    let cursor = 0;
    let snapshot: JobSnapshot | undefined = first;
    while (snapshot) {
      yield { type: 'snapshot', value: progressOf(snapshot), cursor: ++cursor };
      if (terminal(snapshot)) {
        yield { type: 'end', reason: 'completed' };
        return;
      }
      if (!pending) await new Promise<void>((resolve) => (wake = resolve));
      wake = undefined;
      if (signal?.aborted) return;
      pending = false;
      snapshot = ctx.jobs.snapshot(jobId);
    }
  } finally {
    off();
    signal?.removeEventListener('abort', onAbort);
  }
}

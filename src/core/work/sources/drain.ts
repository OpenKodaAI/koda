import { queueUnsent } from './capture';
import type { SyncCtx } from './context';
import { failureOf, type Failure } from './failures';
import { LinkPaused, type Inbound } from './inbound';
import type { LinkRow } from './links';
import { pushRow, type Pushed } from './push';
import { issueIdOf } from './read';

/** Sends what waits for a link, in the order it was written for each task (L17 §4.6). */

export interface Drained {
  failure?: { code: string; network: boolean } | undefined;
  /** When a row can be tried again. */
  nextAt: number | null;
  /** The credential or the limit of the account stops everything else as well. */
  stopped?: Failure | undefined;
}

export function createDrain(ctx: SyncCtx, inbound: Inbound) {
  /** Not before this time. A new start tries everything at once. */
  const waits = new Map<string, number>();

  function fill(link: LinkRow): boolean {
    let added = false;
    for (const task of ctx.board.reads.external.unsentOf(link.id)) {
      if (ctx.outbox.isFull(link.id)) break;
      ctx.db.write((tx) => queueUnsent(ctx, tx, link, task));
      added = true;
    }
    return added;
  }

  async function pass(link: LinkRow, signal: AbortSignal): Promise<Drained> {
    const behind = new Set<string>();
    let nextAt: number | null = null;
    let failure: Failure | undefined;
    const wait = (row: { id: string; task_id: string }, until: number) => {
      behind.add(row.task_id);
      nextAt = Math.min(nextAt ?? until, until);
      waits.set(row.id, until);
    };
    for (const row of ctx.outbox.queue(link.id)) {
      if (behind.has(row.task_id)) continue;
      const until = waits.get(row.id) ?? 0;
      if (until > ctx.clock.now()) {
        wait(row, until);
        failure ??= {
          kind: 'transient',
          code: ctx.outbox.get(row.id)?.last_error ?? 'net.unreachable',
          network: false,
        };
        continue;
      }
      waits.delete(row.id);
      const pushed = await pushRow(
        ctx,
        link,
        row.id,
        async (task, stop) => {
          const where = { link, scopeId: link.scope_id };
          const id = issueIdOf(task);
          const issue = await inbound.readIssue(link.source, link.account_id, id, where, stop);
          if (issue === undefined) throw new Unreadable();
          return issue;
        },
        signal,
      ).catch((error: unknown) => {
        if (error instanceof LinkPaused) throw error;
        if (error instanceof Unreadable) return unreadable(ctx);
        const read = failureOf(error);
        return read.kind === 'transient'
          ? {
              kind: 'wait' as const,
              until: ctx.clock.now() + (read.waitMs ?? 60_000),
              failure: read,
            }
          : { kind: 'stop' as const, failure: read };
      });
      if (pushed.kind === 'done') continue;
      failure = pushed.failure ?? failure;
      if (pushed.kind === 'stop') return { nextAt, ...reported(failure), stopped: pushed.failure };
      wait(row, pushed.until);
      // The next request would be refused as well.
      if (pushed.failure.kind === 'transient' && pushed.failure.code === 'rpc.rate_limited')
        return { nextAt, ...reported(failure), stopped: pushed.failure };
    }
    return { nextAt, ...reported(failure) };
  }

  return {
    /** Forgets what the rows wait for. */
    hurry: (linkId: string) => {
      for (const { id } of ctx.outbox.queue(linkId)) waits.delete(id);
    },
    hasWork: (linkId: string) =>
      ctx.outbox.queue(linkId).some(({ id }) => (waits.get(id) ?? 0) <= ctx.clock.now()) ||
      ctx.board.reads.external.unsentOf(linkId).length > 0,
    async run(link: LinkRow, signal: AbortSignal): Promise<Drained> {
      let drained: Drained;
      do {
        fill(link);
        drained = await pass(link, signal);
        // Room that the last pass made can hold what found none before.
      } while (
        !drained.stopped &&
        drained.failure === undefined &&
        !signal.aborted &&
        !ctx.stopped() &&
        !ctx.outbox.isFull(link.id) &&
        ctx.board.reads.external.unsentOf(link.id).length > 0
      );
      if (ctx.board.reads.external.unsentOf(link.id).length > 0)
        drained.failure = { code: 'tasks.outbox_full', network: false };
      return drained;
    },
  };
}
export type Drain = ReturnType<typeof createDrain>;

class Unreadable extends Error {}
const unreadable = (ctx: SyncCtx): Extract<Pushed, { kind: 'wait' }> => ({
  kind: 'wait',
  until: ctx.clock.now() + 60_000,
  failure: { kind: 'transient', code: 'tasks.external_unparseable', network: false },
});
const reported = (failure: Failure | undefined): Pick<Drained, 'failure'> =>
  failure
    ? { failure: { code: failure.code, network: failure.kind === 'transient' && failure.network } }
    : {};

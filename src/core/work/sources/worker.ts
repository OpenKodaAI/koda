import { asKodaError, inBackground } from '../../kernel';
import { linkChanged, type SyncCtx } from './context';
import type { Drain } from './drain';
import { BACKOFF_MIN, failureOf, waitAfter, type Failure } from './failures';
import { LinkPaused, type Inbound } from './inbound';
import { hasJob, type Jobs } from './jobs';
import { alignLinks, expire, nextExpiry } from './lifecycle';
import type { LinkRow } from './links';
import type { NoteStore } from './notes';
import type { LinkedSource } from './ports';
import { PASS_MS, type Refresh } from './refresh';
import { selfFor } from './read';

/**
 * The one loop of the task sync: an account does one thing at a time, so a read for an event and
 * the read before a push never cross. It sleeps until something is due and has one timer.
 */

const LONGEST = 12 * 3_600_000;
const NEW_TASKS = 200;

interface Lane {
  busy: boolean;
  /** Woken while it was busy. */
  again: boolean;
  /** Reads wait until then. */
  notBefore: number;
  failures: number;
}

export function createWorker(deps: {
  ctx: SyncCtx;
  jobs: Jobs;
  notes: NoteStore;
  inbound: Inbound;
  drain: Drain;
  refresh: Refresh;
}) {
  const { ctx, jobs, notes, inbound, drain, refresh } = deps;
  const lanes = new Map<string, Lane>();
  /** When the MCP pass of a link or of an account runs. Absent: now. */
  const passes = new Map<string, number>();
  /** When a row of a link can be tried again. */
  const retries = new Map<string, number>();
  const running = new Set<Promise<void>>();
  let stop = new AbortController();
  let started = false;
  let cancel: (() => void) | undefined;

  const sources: readonly LinkedSource[] = ['linear', 'jira'];
  const sourceOf = (accountId: string) =>
    sources.find((source) => source === ctx.accounts.get(accountId)?.integrationId);
  const linksOf = (accountId: string) =>
    ctx.links.all().filter((link) => link.account_id === accountId);
  const laneOf = (accountId: string): Lane => {
    const lane = lanes.get(accountId) ?? { busy: false, again: false, notBefore: 0, failures: 0 };
    lanes.set(accountId, lane);
    return lane;
  };

  /** Runs one kind of work of a link. A link that was paused by it is no failure. */
  async function forLink(work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      if (!(error instanceof LinkPaused)) throw error;
    }
  }

  /** Reads what events named and what must be read again after a break. */
  async function read(source: LinkedSource, accountId: string, signal: AbortSignal) {
    let made = 0;
    for (const note of notes.of(accountId).issues) {
      if (signal.aborted) return;
      if (made >= NEW_TASKS) {
        laneOf(accountId).notBefore = ctx.clock.now() + BACKOFF_MIN;
        break;
      }
      await forLink(async () => {
        if (await inbound.changed(source, accountId, note, signal)) made += 1;
      });
    }
    for (const id of notes.of(accountId).links) {
      const link = ctx.links.get(id);
      await forLink(async () => {
        if (link?.state !== 'active') return;
        await inbound.checkScope(link, signal);
        for (const { id: taskId } of ctx.board.reads.external.ofLink(link.id)) {
          const task = ctx.board.reads.find(taskId);
          if (task && !signal.aborted) await inbound.refresh(task, source, accountId, signal);
        }
        if (!signal.aborted) await refresh.newest(link, signal);
      });
      if (signal.aborted) return;
      ctx.db.write((tx) => notes.readLink(tx, accountId, id));
    }
    if (notes.of(accountId).single) {
      await refresh.single(source, accountId, signal);
      if (!signal.aborted) ctx.db.write((tx) => notes.readLink(tx, accountId, null));
    }
  }

  function end(link: LinkRow, failure: { code: string; network: boolean } | undefined) {
    if (!ctx.links.get(link.id)) return;
    const next = [retries.get(link.id), link.transport === 'mcp' ? passes.get(link.id) : undefined];
    const due = next.flatMap((at) => at ?? []);
    ctx.db.write((tx) => {
      if (!failure) ctx.links.change(tx, link.id, { last_synced_at: ctx.clock.now() });
      linkChanged(ctx, tx, link);
      jobs.ended(tx, link.id, {
        error: failure,
        nextDueAt: due.length > 0 ? Math.min(...due) : null,
      });
    });
  }

  async function send(link: LinkRow, signal: AbortSignal): Promise<Failure | undefined> {
    if (!link.two_way || ctx.stopped() || !drain.hasWork(link.id)) return undefined;
    ctx.db.write((tx) => jobs.running(tx, link.id));
    let stopped: Failure | undefined;
    let failure: { code: string; network: boolean } | undefined;
    try {
      await forLink(async () => {
        const drained = await drain.run(link, signal);
        ({ stopped, failure } = drained);
        if (drained.nextAt === null) retries.delete(link.id);
        else retries.set(link.id, drained.nextAt);
      });
    } finally {
      if (!signal.aborted) end(link, failure);
    }
    return stopped;
  }

  async function pass(link: LinkRow, signal: AbortSignal): Promise<void> {
    if (link.transport !== 'mcp' || (passes.get(link.id) ?? 0) > ctx.clock.now()) return;
    ctx.db.write((tx) => jobs.running(tx, link.id));
    passes.set(link.id, ctx.clock.now() + PASS_MS);
    let failure: { code: string; network: boolean } | undefined;
    try {
      await forLink(() => refresh.link(link, signal));
    } catch (error) {
      const why = failureOf(error);
      failure = { code: why.code, network: why.kind === 'transient' && why.network };
      if (why.kind === 'transient') return;
      throw error;
    } finally {
      if (!signal.aborted) end(link, failure);
    }
  }

  async function work(accountId: string, signal: AbortSignal): Promise<void> {
    const source = sourceOf(accountId);
    const again = alignLinks(ctx, jobs, accountId);
    if (again.length > 0) ctx.db.write((tx) => notes.readAgain(tx, accountId, again));
    if (!source || ctx.accounts.get(accountId)?.status !== 'connected') return;
    const lane = laneOf(accountId);
    if (lane.notBefore > ctx.clock.now()) return;
    const active = () => linksOf(accountId).filter((link) => link.state === 'active');
    if (active().some((link) => link.two_way)) await selfFor(ctx, source, accountId, signal);
    await read(source, accountId, signal);
    // Nothing is sent before everything was read (§5.10.7).
    for (const link of active()) {
      if (signal.aborted) return;
      const stopped = await send(link, signal);
      if (!stopped) continue;
      const asked = stopped.kind === 'transient' ? stopped.waitMs : undefined;
      lane.notBefore = ctx.clock.now() + waitAfter(1, asked);
      return;
    }
    if (ctx.accounts.hasApi(accountId)) return;
    for (const link of active()) await pass(link, signal);
    if ((passes.get(accountId) ?? 0) > ctx.clock.now()) return;
    if (ctx.board.reads.external.single(source, accountId).length === 0) return;
    passes.set(accountId, ctx.clock.now() + PASS_MS);
    await refresh.single(source, accountId, signal);
  }

  /** A failure outside of one row: the whole account waits. */
  function failed(accountId: string, error: unknown): void {
    const lane = laneOf(accountId);
    const failure = failureOf(error);
    lane.failures += 1;
    const asked = failure.kind === 'transient' ? failure.waitMs : undefined;
    lane.notBefore = ctx.clock.now() + waitAfter(lane.failures, asked);
    ctx.logger.info('task sync failed', { code: asKodaError(error).code, accountId });
    const network = failure.kind === 'transient' && failure.network;
    for (const link of linksOf(accountId))
      if (link.state === 'active' && hasJob(link)) end(link, { code: failure.code, network });
  }

  async function run(accountId: string): Promise<void> {
    const lane = laneOf(accountId);
    const { signal } = stop;
    lane.busy = true;
    try {
      do {
        lane.again = false;
        try {
          await work(accountId, signal);
          if (lane.notBefore <= ctx.clock.now()) lane.failures = 0;
        } catch (error) {
          if (!signal.aborted) failed(accountId, error);
        }
      } while (lane.again && !signal.aborted && lane.notBefore <= ctx.clock.now());
    } finally {
      lane.busy = false;
      if (started) arm();
    }
  }

  /** Every time something is due, so that nothing is left behind without a reason (§5.10.7). */
  function dueTimes(): number[] {
    const now = ctx.clock.now();
    const times: (number | null | undefined)[] = [nextExpiry(ctx)];
    for (const { id, status } of ctx.accounts.list()) {
      const source = sourceOf(id);
      if (!source || status !== 'connected' || laneOf(id).busy) continue;
      const { notBefore } = laneOf(id);
      const later = (at: number) => Math.max(at, notBefore);
      const { issues, links, single } = notes.of(id);
      if (issues.length > 0 || links.length > 0 || single) times.push(later(now));
      const mcp = !ctx.accounts.hasApi(id);
      for (const link of linksOf(id)) {
        if (link.state !== 'active') continue;
        if (link.two_way && !ctx.stopped()) {
          if (drain.hasWork(link.id)) times.push(later(now));
          else if (retries.has(link.id)) times.push(later(retries.get(link.id) ?? now));
        }
        if (mcp && link.transport === 'mcp') times.push(later(passes.get(link.id) ?? now));
      }
      if (mcp && ctx.board.reads.external.single(source, id).length > 0)
        times.push(later(passes.get(id) ?? now));
    }
    return times.flatMap((at) => at ?? []);
  }

  function arm(): void {
    cancel?.();
    cancel = undefined;
    const times = dueTimes();
    if (times.length === 0) return;
    // A wait of nothing would run again at once for work that cannot be done now.
    const wait = Math.max(1_000, Math.min(LONGEST, Math.min(...times) - ctx.clock.now()));
    cancel = ctx.clock.setTimer(wait, () => {
      inBackground(ctx.logger, 'links that expire', () => expire(ctx));
      wakeAll();
    });
  }

  function wake(accountId: string): void {
    if (!started) return;
    const lane = laneOf(accountId);
    if (lane.busy) {
      lane.again = true;
      return;
    }
    const task = run(accountId);
    running.add(task);
    inBackground(ctx.logger, 'task sync', () => task.finally(() => running.delete(task)));
  }

  function wakeAll(): void {
    const accounts = new Set([
      ...ctx.links.all().map((link) => link.account_id),
      ...ctx.accounts
        .list()
        .filter(({ id }) => sourceOf(id))
        .map(({ id }) => id),
    ]);
    for (const id of accounts) wake(id);
    if (accounts.size === 0) arm();
  }

  return {
    wake,
    wakeAll,
    /** Makes a link due: what waits for another try, and its pass. The wait of a limit holds. */
    hurry(link: LinkRow): void {
      drain.hurry(link.id);
      retries.delete(link.id);
      passes.delete(link.id);
    },
    limited: (accountId: string) => laneOf(accountId).notBefore > ctx.clock.now(),
    start(): void {
      if (started) return;
      started = true;
      stop = new AbortController();
      ctx.db.write((tx) => {
        jobs.reset(tx);
        for (const link of ctx.links.all()) jobs.fit(tx, link);
      });
      expire(ctx);
      wakeAll();
    },
    async stop(): Promise<void> {
      started = false;
      cancel?.();
      cancel = undefined;
      stop.abort();
      await Promise.allSettled([...running]);
    },
    /** Resolves when nothing runs. For tests. */
    async idle(): Promise<void> {
      while (running.size > 0) await Promise.allSettled([...running]);
    },
  };
}
export type Worker = ReturnType<typeof createWorker>;

import type { PipelineView } from '@koda/contracts/entities/forge';
import { idSchema } from '@koda/contracts/schemas/ids';
import type { ForgeDeps, ForgeTarget } from './ports';
import { fail, scope } from './protocol';
import { toIso } from '../kernel';
import type { ForgeStatus } from '@koda/contracts/entities/code';

/** The window of every forge is an hour. A server that names a later moment is wrong (R5756). */
export const LONGEST_LIMIT_MS = 3_600_000;
/** The first requests after a limit do not all come together. */
const JITTER_MS = 5_000;

export class Pool {
  readonly inferred = new Map<string, PipelineView['stages'] | null>();
  readonly closed = new AbortController();
  private pending = new Map<string, Set<Promise<unknown>>>();
  private limits = new Map<string, { until: number; low: boolean }>();
  private expired = new Set<string>();
  constructor(readonly deps: ForgeDeps) {}
  async slot<T>(t: ForgeTarget, signal: AbortSignal, run: () => Promise<T>): Promise<T> {
    let active = this.pending.get(t.accountId);
    if (!active) {
      active = new Set();
      this.pending.set(t.accountId, active);
    }
    while (active.size >= 4) {
      await Promise.race(active).catch(() => {});
      if (signal.aborted) fail('rpc.cancelled');
    }
    const p = run();
    active.add(p);
    try {
      return await p;
    } finally {
      active.delete(p);
    }
  }
  private tasks = new Set<Promise<void>>();
  background(p: Promise<void>) {
    const task = p.catch(() => {});
    this.tasks.add(task);
    void task.finally(() => this.tasks.delete(task));
  }
  async close() {
    this.closed.abort();
    await Promise.allSettled(this.tasks);
    await Promise.allSettled([...this.pending.values()].flatMap((set) => [...set]));
  }
  cacheScope(repoId: string, worktreeId?: string): string | undefined {
    const t = this.deps.resolve(repoId, worktreeId);
    if (!t || t.repoId !== repoId || t.expired || this.closed.signal.aborted) return undefined;
    const key = scope(t);
    return this.expired.has(key) ? undefined : key;
  }
  status(repoId: string): ForgeStatus {
    const t = this.deps.resolve(repoId);
    if (!t) return { state: 'no-account' };
    const account = { id: idSchema('acc').parse(t.accountId), handle: t.handle };
    if (t.expired || this.expired.has(scope(t))) return { account, state: 'expired' };
    const until = this.until(t);
    if (until) return { account, state: 'rate-limited', resetAt: toIso(until) };
    const failed = this.deps.db.conn
      .prepare('select 1 from forge_sync where repo_id=? and account_id=? and backoff_ms>0')
      .get(repoId, t.accountId);
    return { account, state: failed ? 'offline' : 'ok' };
  }
  until(t: ForgeTarget) {
    const now = this.deps.clock.now();
    // One that lies further away came from a header before R5756, or the clock was set back.
    const farthest = now + LONGEST_LIMIT_MS + JITTER_MS;
    const persisted = this.deps.db.conn
      .prepare('select max(rate_reset_at) from forge_sync where account_id=? and rate_reset_at<=?')
      .pluck()
      .get(t.accountId, farthest);
    const known = this.limits.get(t.accountId)?.until ?? 0;
    const n = Math.max(known <= farthest ? known : 0, Number(persisted ?? 0));
    return n > now ? n : 0;
  }
  low(t: ForgeTarget) {
    return this.limits.get(t.accountId)?.low ?? false;
  }
  async denied(t: ForgeTarget, status: number, verifyExpiry?: () => Promise<boolean>) {
    if (status !== 401 && this.until(t)) fail('rpc.rate_limited');
    if (status !== 401 && status !== 403) return;
    if (verifyExpiry) {
      // A transient denial must not outlive a successful identity check or a reconnect.
      const expired = await verifyExpiry().finally(() => this.expired.delete(scope(t)));
      if (expired) fail('integrations.account_expired');
    }
    fail(status === 401 ? 'integrations.account_expired' : 'integrations.scope_missing');
  }
  observe(t: ForgeTarget, r: Response) {
    if (r.status === 401) this.expired.add(scope(t));
    else if (r.ok || r.status === 304) this.expired.delete(scope(t));
    const get = (name: string) =>
      r.headers.get('x-ratelimit-' + name) ?? r.headers.get('ratelimit-' + name);
    const remaining = Number(get('remaining') ?? NaN),
      limit = Number(get('limit')),
      reset = Number(get('reset')) * 1000;
    const now = this.deps.clock.now();
    const capped = (time: number) => Math.min(time, now + LONGEST_LIMIT_MS);
    let until = this.until(t);
    if (remaining === 0) until = Math.max(until, reset > now ? capped(reset) : now + 60000);
    const retry = r.headers.get('retry-after');
    if (r.status === 429 || (r.status === 403 && retry !== null)) {
      const time =
        retry === null ? NaN : /^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry);
      const jitter = parseInt(scope(t).slice(0, 4), 16) % (JITTER_MS + 1);
      until = Math.max(until, (time >= now ? capped(time) : now + 60000) + jitter);
    }
    this.limits.set(t.accountId, {
      until,
      low:
        r.headers.get('x-ratelimit-nearlimit') === 'true' ||
        (Number.isFinite(remaining) ? remaining < limit * 0.1 : this.low(t)),
    });
  }
}

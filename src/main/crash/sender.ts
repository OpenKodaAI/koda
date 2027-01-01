import type { CrashEndpoint } from '@koda/contracts/security/crash-envelope';
import type { MainClock } from '../crash-history';
import type { Outbox } from './outbox';
import { SENDS_PER_HOUR, type CrashState } from './state';

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const LAST_RETRY_MS = 6 * HOUR_MS;
/** The Core puts a report there when it dies, and nobody tells main. */
const LOOK_AGAIN_MS = 5 * MINUTE_MS;
const ANSWER_MS = 30_000;

export interface Answer {
  status: number;
  /** `Retry-After`, when the server gave a number. */
  retryAfterMs?: number | undefined;
}
/** Sends one body. It follows no redirect and rejects when nobody answers. */
export type Post = (
  url: string,
  headers: Record<string, string>,
  body: string,
  signal: AbortSignal,
) => Promise<Answer>;

export interface SenderDeps {
  clock: MainClock;
  outbox: Outbox;
  post: Post;
  client: string;
  state: CrashState;
  save: () => Promise<void>;
}

/**
 * Sends what is in the outbox and nothing else (L29 §5.9.2), one at a time: at most ten in an hour,
 * and after a failure later and later. `stop` ends a send that is on its way.
 */
export function createSender(deps: SenderDeps, endpoint: CrashEndpoint) {
  const { clock, outbox, state } = deps;
  const stopped = new AbortController();
  let cancel: () => void = () => undefined;
  /** Failures one after the other: the server is away. */
  let away = 0;
  /** Failures of one report. It goes behind the others, so one that is refused holds back none. */
  const failed = new Map<string, { times: number; until: number }>();
  let running: Promise<void> = Promise.resolve();

  const later = (ms: number) => {
    if (stopped.signal.aborted) return;
    cancel = clock.setTimer(ms, () => {
      running = round();
    });
  };

  async function send(envelope: string): Promise<Answer | undefined> {
    const limit = new AbortController();
    const end = clock.setTimer(ANSWER_MS, () => limit.abort());
    try {
      return await deps.post(
        endpoint.url,
        {
          'content-type': 'application/x-sentry-envelope',
          'x-sentry-auth': `Sentry sentry_version=7, sentry_client=${deps.client}, sentry_key=${endpoint.key}`,
        },
        envelope,
        AbortSignal.any([stopped.signal, limit.signal]),
      );
    } catch {
      return undefined;
    } finally {
      end();
    }
  }

  /** The report to try now, or how long none is to be tried. */
  async function choose(): Promise<string | number> {
    const now = clock.now();
    const recent = state.sends.filter((at) => at > now - HOUR_MS && at <= now);
    state.sends = recent;
    const ids = await outbox.list(now);
    if (ids.length === 0) return LOOK_AGAIN_MS;
    const [oldest = now] = recent;
    if (recent.length >= SENDS_PER_HOUR) return oldest + HOUR_MS - now;
    const order = (id: string) => failed.get(id)?.times ?? 0;
    const due = ids.filter((id) => (failed.get(id)?.until ?? 0) <= now);
    const [first] = due.sort((a, b) => order(a) - order(b));
    if (first !== undefined) return first;
    const soonest = Math.min(...ids.map((id) => failed.get(id)?.until ?? now));
    return Math.min(soonest - now, LOOK_AGAIN_MS);
  }

  /** One report. The answer is how long to wait for the next. */
  async function next(): Promise<number> {
    const id = await choose();
    if (typeof id === 'number') return id;
    const envelope = await outbox.read(id);
    if (envelope === undefined || stopped.signal.aborted) return 0;
    state.sends.push(clock.now());
    const answer = await send(envelope);
    if (stopped.signal.aborted) return 0;
    if (answer && answer.status >= 200 && answer.status < 300) {
      await outbox.remove(id);
      failed.delete(id);
      away = 0;
      state.lastSentAt = clock.now();
      delete state.lastError;
      return 0;
    }
    state.lastError = { status: answer?.status ?? null };
    const asked = Math.min(answer?.retryAfterMs ?? 0, 24 * HOUR_MS);
    const pause = (times: number) =>
      Math.max(asked, Math.min(2 ** times * MINUTE_MS, LAST_RETRY_MS));
    const times = failed.get(id)?.times ?? 0;
    failed.set(id, { times: times + 1, until: clock.now() + pause(times) });
    away += 1;
    return pause(away - 1);
  }

  async function round(): Promise<void> {
    for (;;) {
      const pause = await next().catch(() => LOOK_AGAIN_MS);
      if (stopped.signal.aborted) return;
      await deps.save().catch(() => undefined);
      if (pause > 0) return later(pause);
    }
  }

  running = round();
  return {
    async stop(): Promise<void> {
      stopped.abort();
      cancel();
      await running;
    },
  };
}
export type Sender = ReturnType<typeof createSender>;

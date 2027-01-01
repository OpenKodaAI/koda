import { asKodaError, type CancelTimer } from '../../kernel';
import type { Interests } from './interest';
import type { EventIntakeDeps } from './ports';
import type { AccountQueue } from './queue';
import type { Recorder } from './record';

/** Connections that a source keeps open (L18 §5.7.2 "Stream"): one per source and account. */

const FIRST_WAIT = 2_000;
const MAX_WAIT = 5 * 60_000;
const CURSORS = 'intake.streams';

interface Wanted {
  source: string;
  accountId: string;
  events: Set<string>;
  queries: string[];
}
interface Open {
  abort: AbortController;
  /** What it was opened for. Another set needs another connection. */
  shape: string;
  work: Promise<void>;
}

export function createStreams(
  deps: Pick<EventIntakeDeps, 'db' | 'clock' | 'meta' | 'logger' | 'accounts'> & {
    interests: Interests;
    recorder: Recorder;
    queue: AccountQueue;
  },
) {
  const { db, clock, meta, interests } = deps;
  const connections = new Map<string, Open>();
  let open = false;

  const cursors = () => (meta.get(CURSORS) ?? {}) as Record<string, string>;

  function wanted(): Map<string, Wanted> {
    const found = new Map<string, Wanted>();
    for (const { source, accountId, events, queries } of interests.all().values()) {
      if (!interests.sourceOf(source)?.stream) continue;
      if (deps.accounts.get(accountId)?.status !== 'connected') continue;
      const key = `${source}:${accountId}`;
      const at = found.get(key) ?? { source, accountId, events: new Set<string>(), queries: [] };
      for (const event of events) at.events.add(event);
      at.queries.push(...queries);
      found.set(key, at);
    }
    return found;
  }

  const pause = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      const cancel: CancelTimer = clock.setTimer(ms, done);
      function done() {
        cancel();
        signal.removeEventListener('abort', done);
        resolve();
      }
      signal.addEventListener('abort', done, { once: true });
      if (signal.aborted) done();
    });

  async function hold(key: string, want: Wanted, signal: AbortSignal): Promise<void> {
    const stream = interests.sourceOf(want.source)?.stream;
    let wait = FIRST_WAIT;
    while (stream && !signal.aborted) {
      try {
        await stream.run(
          want,
          { events: want.events, queries: want.queries, cursor: cursors()[key] ?? null },
          (events, cursor) =>
            deps.queue.run({ source: want.source, account_id: want.accountId }, async () => {
              if (signal.aborted) return;
              // Each event names its own resource; the account is what they share.
              const staged = await deps.recorder.stage(
                { source: want.source, accountId: want.accountId, resource: '*' },
                events,
                { via: 'stream', wanted: (name) => want.events.has(name) },
              );
              db.write((tx) => {
                deps.recorder.commit(tx, staged);
                meta.set(tx, CURSORS, { ...cursors(), [key]: cursor });
              });
              wait = FIRST_WAIT;
            }),
          signal,
        );
      } catch (error) {
        if (!signal.aborted)
          deps.logger.warn('event stream ended', {
            source: want.source,
            code: asKodaError(error).code,
          });
      }
      await pause(wait, signal);
      wait = Math.min(MAX_WAIT, wait * 2);
    }
  }

  function refresh(): void {
    if (!open) return;
    const all = wanted();
    for (const [key, { abort, shape }] of connections) {
      const want = all.get(key);
      if (want && shape === shapeOf(want)) continue;
      abort.abort();
      connections.delete(key);
    }
    const stale = Object.keys(cursors()).filter((key) => !all.has(key));
    if (stale.length > 0)
      // Turned off: the next time starts from what is new then.
      db.write((tx) =>
        meta.set(
          tx,
          CURSORS,
          Object.fromEntries(Object.entries(cursors()).filter(([key]) => !stale.includes(key))),
        ),
      );
    for (const [key, want] of all) {
      if (connections.has(key)) continue;
      const abort = new AbortController();
      connections.set(key, {
        abort,
        shape: shapeOf(want),
        work: hold(key, want, abort.signal),
      });
    }
  }

  const shapeOf = ({ events, queries }: Wanted) => JSON.stringify([[...events].sort(), queries]);

  return {
    refresh,
    start(): void {
      open = true;
      refresh();
    },
    async stop(): Promise<void> {
      open = false;
      const all = [...connections.values()];
      connections.clear();
      for (const { abort } of all) abort.abort();
      await Promise.all(all.map(({ work }) => work));
    },
  };
}

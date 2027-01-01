import { KodaError, type Clock, type Logger } from '../../kernel';
import type { HostConnections, HostLink } from '../ports';
import type { AttemptRequest, Attempts } from './attempt';
import { createBook } from './book';
import {
  refusal,
  statusOf,
  WAITS,
  type DisconnectReason,
  type Entry,
  type LinkNote,
  type LinkRecords,
} from './entry';
import { asFailure, LinkFailure } from './failure';
import { backoffMs, nextState, type LinkEvent } from './link-state';
import type { LoginQuestion } from './login';
import { reach } from './reach';
import { routeOf } from './route';
import type { CheckedKey } from './trust';

/** One link per host, shared by everything that needs it (L24b §4.1, §5.1, §5.11). */

export const UNUSED_MS = 10 * 60_000;

/** Puts a question of one host to the person who asked for the connection. */
export type AskAbout = (hostId: string, question: LoginQuestion) => Promise<string[] | undefined>;

export interface ConnectionManager extends HostConnections {
  /** Asks what must be asked. The way out of `failed` and `needs_user`. */
  connect(hostId: string, ask: AskAbout | undefined, signal?: AbortSignal): Promise<HostLink>;
  disconnect(hostId: string): void;
  /** The row says now how to reach another place. */
  edited(hostId: string): void;
  /** The key on the screen was confirmed and stored. */
  trusted(hostId: string): void;
  /** Attempts that failed one after another. */
  attempts(hostId: string): number;
  shown(hostId: string): CheckedKey | undefined;
  showed(hostId: string, key: CheckedKey): void;
  /** Another network, or awake again: what waits for its turn is tried at once. */
  nudge(): void;
  /** The vault opened, so the logins that needed a stored secret can be tried again (R5765). */
  unlocked(): void;
  /** The row is gone, or the host was archived. */
  drop(hostId: string): void;
  stop(): void;
}

export function createConnections(deps: {
  clock: Clock;
  random(): number;
  attempts: Attempts;
  records: LinkRecords;
  /**
   * What a host is owed before anybody else uses the link (L24b §5.23). The attempt waits for it.
   * It throws only when the link was lost.
   */
  prepare?(link: HostLink, signal: AbortSignal): Promise<void>;
  logger?: Pick<Logger, 'warn'>;
}): ConnectionManager {
  const { clock, attempts, records } = deps;
  const book = createBook(
    records,
    (entry) => {
      if (wanted(entry)) void start(entry, 'need');
    },
    deps.logger,
  );
  let stopped = false;

  const wanted = (entry: Entry) =>
    !stopped && (entry.holds > 0 || records.get(entry.id)?.keepConnected === true);

  /** Never leaves a rejection without a listener: nobody may wait for an attempt of a timer. */
  function start(entry: Entry, event: LinkEvent, ask?: AskAbout): Promise<HostLink> {
    clearTimers(entry);
    entry.running?.abort.abort();
    // Nothing that comes after this one could close it.
    entry.up?.end();
    entry.up = undefined;
    const abort = new AbortController();
    book.step(entry, event, { via: null });
    const promise = attempt(entry, abort.signal, ask).finally(() => {
      if (entry.running?.promise === promise) entry.running = undefined;
    });
    promise.catch(() => undefined);
    entry.running = { promise, abort };
    return promise;
  }

  /** The link to the jump host in front of `entry`. Its own state decides. */
  function through(entry: Entry, ask?: AskAbout): AttemptRequest['through'] {
    return async (hops, signal) => {
      const { get, hop } = records;
      const jump = await routeOf(book.record(entry.id), hops, {
        get,
        hop,
        target: attempts.target,
      });
      if (!jump) throw new KodaError('host.invalid');
      const held = hold(jump.id);
      try {
        return await (ask ? connect(jump.id, ask, signal) : need(jump.id, signal));
      } catch (error) {
        const { event, code, reason, via = jump.id } = asFailure(error);
        throw new LinkFailure(event, code, { via, ...(reason ? { reason } : {}) });
      } finally {
        // The way through it counts as use from here on.
        held.release();
      }
    };
  }

  async function attempt(entry: Entry, signal: AbortSignal, ask?: AskAbout): Promise<HostLink> {
    try {
      const { up, platform, closed } = await reach(
        entry,
        { book, attempts, clock },
        {
          signal,
          ask: ask && ((question) => ask(entry.id, question)),
          through: through(entry, ask),
          again: through(entry),
          onRecord: (hostKey) => records.save(entry.id, { hostKey }, []),
          onUse: () => watchUse(entry),
        },
      );
      try {
        await deps.prepare?.(up.link, signal);
        if (signal.aborted) throw new KodaError('host.offline');
      } catch (error) {
        up.end();
        // Whoever ended the attempt has already put the entry in its state.
        throw signal.aborted ? new KodaError('host.offline') : asFailure(error);
      }
      entry.up = up;
      const known = records.get(entry.id)?.platform;
      const patch = { lastSeenAt: clock.now(), ...(platform === known ? {} : { platform }) };
      book.change(entry, { state: 'online', attempts: 0, error: null }, patch, [
        { type: 'host.connected' },
      ]);
      void closed.then(() => {
        if (entry.up === up) ended(entry, 'lost');
      });
      watchUse(entry);
      return up.link;
    } catch (error) {
      // Only the attempt of the entry may move it. Another one can already run.
      const mine = entry.running?.abort.signal === signal;
      if (error instanceof LinkFailure && mine) failed(entry, error);
      throw error;
    }
  }

  function failed(entry: Entry, { event, code: error, via, reason }: LinkFailure): void {
    if (event === 'lost' || event === 'disconnect')
      return retry(entry, { error, via: via ?? null });
    if (via !== undefined) {
      const { state } = book.entry(via);
      return book.change(entry, { state: WAITS.has(state) ? state : 'idle', via, error });
    }
    const why = event === 'auth-rejected' ? 'auth' : reason;
    const notes: LinkNote[] = why ? [{ type: 'host.needs_user', reason: why }] : [];
    if (event === 'key-mismatch') notes.push({ type: 'host.key_mismatch' });
    book.step(entry, event, { error }, notes);
  }

  /** Tries again later when somebody waits. Otherwise the next need does (R4634). */
  function retry(entry: Entry, to: Partial<Entry>, notes: LinkNote[] = []): void {
    if (!wanted(entry))
      return book.change(entry, { ...to, via: null, state: 'idle', attempts: 0 }, {}, notes);
    const wait = backoffMs(entry.attempts, deps.random);
    book.step(entry, 'lost', { ...to, attempts: entry.attempts + 1 }, notes);
    entry.cancelRetry = clock.setTimer(wait, () => void start(entry, 'timer'));
  }

  function ended(entry: Entry, reason: DisconnectReason): void {
    const { up } = entry;
    entry.up = undefined;
    clearTimers(entry);
    records.save(entry.id, { lastSeenAt: clock.now() }, []);
    // Nobody lost anything when nobody used it.
    const idle = reason === 'lost' && !wanted(entry) && up?.used() === 0;
    const notes: LinkNote[] = [{ type: 'host.disconnected', reason: idle ? 'unused' : reason }];
    if (reason === 'lost') retry(entry, { error: 'host.offline' }, notes);
    else book.change(entry, { state: 'idle', error: null }, {}, notes);
    up?.end();
  }

  function watchUse(entry: Entry): void {
    if (!entry.up || entry.up.used() > 0 || wanted(entry)) {
      entry.cancelClose?.();
      entry.cancelClose = undefined;
    } else entry.cancelClose ??= clock.setTimer(UNUSED_MS, () => ended(entry, 'unused'));
  }

  function clearTimers(entry: Entry): void {
    entry.cancelRetry?.();
    entry.cancelClose?.();
    entry.cancelRetry = entry.cancelClose = undefined;
  }

  /** Ends what there is. A state that waits for a person stays, except after an edit. */
  function close(entry: Entry, event: 'disconnect' | 'edited', reason: DisconnectReason): void {
    entry.running?.abort.abort();
    entry.running = undefined;
    clearTimers(entry);
    if (entry.up) return ended(entry, reason);
    const clean = { via: null, attempts: 0, error: null };
    // "Another machine" is no question that a new attempt would lose: it looks again (R5432).
    const elsewhere = event === 'disconnect' && entry.error === 'host.place_changed';
    if ((event === 'edited' && entry.via !== null) || elsewhere)
      book.change(entry, { ...clean, state: 'idle' });
    else if (event === 'edited' || !WAITS.has(entry.state)) book.step(entry, event, clean);
  }

  // `async` turns what a row says into a rejection.
  const need = async (id: string, signal?: AbortSignal): Promise<HostLink> => {
    if (signal?.aborted) throw new KodaError('rpc.cancelled');
    if (stopped) throw new KodaError('host.offline');
    book.record(id);
    const entry = book.entry(id);
    if (entry.up) return entry.up.link;
    if (entry.running) return withSignal(entry.running.promise, signal);
    const reason = refusal(entry);
    if (reason) throw reason;
    return withSignal(start(entry, 'need'), signal);
  };

  async function connect(
    id: string,
    ask: AskAbout | undefined,
    signal?: AbortSignal,
  ): Promise<HostLink> {
    book.record(id);
    const entry = book.entry(id);
    // An attempt in the background may ask nobody. When it fails, this one asks.
    while (entry.running) {
      const { promise } = entry.running;
      await withSignal(promise, signal).catch((error: unknown) => {
        if (signal?.aborted) throw error;
      });
    }
    if (stopped) throw new KodaError('host.offline');
    if (entry.up) return entry.up.link;
    if (nextState(entry.state, 'connect') === undefined)
      throw refusal(entry) ?? new KodaError('host.offline');
    return withSignal(start(entry, 'connect', ask), signal);
  }

  function hold(id: string) {
    const entry = book.entry(id);
    entry.holds += 1;
    watchUse(entry);
    let held = true;
    return {
      release() {
        if (!held) return;
        held = false;
        entry.holds -= 1;
        watchUse(entry);
        if (entry.state !== 'backoff' || wanted(entry)) return;
        clearTimers(entry);
        book.change(entry, { state: 'idle', attempts: 0, via: null });
      },
    };
  }

  return {
    need,
    connect,
    hold,
    current: (id) => book.find(id)?.up?.link,
    status: (id) => statusOf(book.entry(id)),
    onStatus: book.listen,
    disconnect: (id) => close(book.entry(id), 'disconnect', 'disconnect'),
    edited(id) {
      const entry = book.entry(id);
      close(entry, 'edited', 'edited');
      // It was the key of another place.
      entry.shown = undefined;
    },
    trusted(id) {
      const entry = book.entry(id);
      if (entry.shown) {
        const { alg, sha256 } = entry.shown;
        const check = { verdict: 'match', against: { alg, sha256, from: 'koda' } } as const;
        entry.shown = { ...entry.shown, check };
      }
      if (entry.via === null && nextState(entry.state, 'trust')) void start(entry, 'trust');
    },
    attempts: (id) => book.find(id)?.attempts ?? 0,
    shown: (id) => book.find(id)?.shown,
    showed(id, key) {
      book.entry(id).shown = key;
    },
    nudge() {
      for (const entry of book.all()) {
        if (entry.state !== 'backoff') continue;
        entry.attempts = 0;
        void start(entry, 'timer');
      }
    },
    unlocked() {
      for (const entry of book.all()) {
        if (entry.state !== 'needs_user' || entry.error !== 'host.secret_missing') continue;
        const host = records.get(entry.id);
        if (entry.via !== null || !(host?.passwordSecret ?? host?.passphraseSecret)) continue;
        book.step(entry, 'edited', { error: null, attempts: 0 });
        if (wanted(entry)) void start(entry, 'need');
      }
    },
    drop(id) {
      const entry = book.find(id);
      if (!entry) return;
      close(entry, 'disconnect', 'disconnect');
      book.remove(id);
    },
    stop() {
      stopped = true;
      for (const entry of book.all()) close(entry, 'disconnect', 'shutdown');
    },
  };
}

/** Ends the wait of one caller. The work goes on for the others. */
function withSignal<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new KodaError('rpc.cancelled'));
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

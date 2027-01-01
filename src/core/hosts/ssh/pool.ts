import type { Clock } from '../../kernel';
import { KodaError } from '../../kernel';
import type { ChannelClass } from '../ports';

/**
 * Who gets a channel on which connection (L24b §5.1). OpenSSH allows ten sessions on one, so long
 * ones are spread over up to four, and a stop always finds room.
 */

export const CHANNEL_LIMITS = {
  /** `MaxSessions` of OpenSSH. A server with a lower one is found out by its first refusal. */
  perConnection: 10,
  longPerConnection: 6,
  reserved: 2,
  connections: 4,
  waitMs: 30_000,
  queue: 256,
} as const;

/** What the pool has to know of a connection. */
export interface Pooled {
  readonly closed: Promise<void>;
  isOpen(): boolean;
  end(): void;
}

interface Member<C extends Pooled> {
  connection: C;
  limit: number;
  open: number;
  long: number;
  /** Open sessions that do not count as use. */
  passing: number;
}
/** One session that is counted on a connection until it is given back. */
interface Place<C extends Pooled> {
  member: Member<C>;
  release(): void;
}
interface Waiter<C extends Pooled> {
  kind: ChannelClass;
  passing: boolean;
  grant(place: Place<C>): void;
  fail(error: KodaError): void;
}

export interface ChannelPool<C extends Pooled> {
  /**
   * Runs `start` where there is room. It calls `ended` when its channel is closed. A `passing`
   * session takes its place like any other and does not count as use.
   */
  open<T>(
    kind: ChannelClass,
    start: (connection: C, ended: () => void) => Promise<T>,
    signal?: AbortSignal,
    passing?: boolean,
  ): Promise<T>;
  /** Sessions that are in use now, and those that wait for room. */
  used(): number;
  /** Ends every connection. */
  end(): void;
}

/** The server did not open the session. The connection itself is well. */
const isRefusal = (error: unknown) =>
  error instanceof Error && error.message.startsWith('(SSH) Channel open failure');

export function createChannelPool<C extends Pooled>(deps: {
  first: C;
  clock: Clock;
  /** One more connection to the same host, without a question to anybody. */
  more(): Promise<C>;
  /** After each change of `used`. */
  onUse(): void;
}): ChannelPool<C> {
  const { clock, onUse } = deps;
  const members: Member<C>[] = [];
  const waiting: Waiter<C>[] = [];
  let growing = false;
  /** The host turned another connection down, so it is not asked again on this link. */
  let refused = false;
  let ended = false;

  function join(connection: C): Member<C> {
    const limit = CHANNEL_LIMITS.perConnection;
    const member: Member<C> = { connection, limit, open: 0, long: 0, passing: 0 };
    members.push(member);
    void connection.closed.then(() => {
      members.splice(members.indexOf(member), 1);
      // Without the first one there is no link: the others end with it.
      if (member === first) end();
      else serve();
    });
    return member;
  }
  const first = join(deps.first);

  function take(kind: ChannelClass, passing: boolean): Place<C> | undefined {
    const member = members.find((one) => {
      // With `MaxSessions 1` nothing can be kept free.
      const kept =
        one === first && kind !== 'control' ? Math.min(CHANNEL_LIMITS.reserved, one.limit - 1) : 0;
      if (one.open >= one.limit - kept) return false;
      return kind !== 'long' || one.long < CHANNEL_LIMITS.longPerConnection;
    });
    if (!member) return undefined;
    const long = kind === 'long' ? 1 : 0;
    member.open += 1;
    member.long += long;
    if (passing) member.passing += 1;
    let held = true;
    return {
      member,
      release() {
        if (!held) return;
        held = false;
        member.open -= 1;
        member.long -= long;
        if (passing) member.passing -= 1;
        serve();
        if (!passing) onUse();
      },
    };
  }

  function serve(): void {
    for (const waiter of [...waiting]) {
      const place = take(waiter.kind, waiter.passing);
      if (place) waiter.grant(place);
    }
    // Short work waits for the others, except where the server allows less than usual.
    const starved = waiting.some(
      ({ kind }) => kind === 'long' || first.limit < CHANNEL_LIMITS.perConnection,
    );
    const full = members.length >= CHANNEL_LIMITS.connections;
    if (!starved || growing || refused || ended || full) return;
    growing = true;
    deps.more().then(
      (connection) => {
        growing = false;
        if (ended) return connection.end();
        join(connection);
        serve();
      },
      () => {
        growing = false;
        refused = true;
      },
    );
  }

  function acquire(kind: ChannelClass, passing: boolean, signal?: AbortSignal): Promise<Place<C>> {
    if (signal?.aborted) return Promise.reject(new KodaError('rpc.cancelled'));
    if (ended || members.length === 0) return Promise.reject(new KodaError('host.offline'));
    const place = take(kind, passing);
    if (place) return Promise.resolve(place);
    if (waiting.length >= CHANNEL_LIMITS.queue) return Promise.reject(new KodaError('host.busy'));
    return new Promise((resolve, reject) => {
      const leave = () => {
        cancel();
        signal?.removeEventListener('abort', stop);
        waiting.splice(waiting.indexOf(waiter), 1);
      };
      const waiter: Waiter<C> = {
        kind,
        passing,
        grant(given) {
          leave();
          resolve(given);
        },
        fail(error) {
          leave();
          reject(error);
        },
      };
      const stop = () => waiter.fail(new KodaError('rpc.cancelled'));
      const cancel = clock.setTimer(CHANNEL_LIMITS.waitMs, () =>
        waiter.fail(new KodaError('host.busy')),
      );
      waiting.push(waiter);
      signal?.addEventListener('abort', stop, { once: true });
      serve();
    });
  }

  function end(): void {
    ended = true;
    for (const waiter of [...waiting]) waiter.fail(new KodaError('host.offline'));
    for (const { connection } of [...members]) connection.end();
  }

  return {
    async open(kind, start, signal, passing = false) {
      for (;;) {
        const { member, release } = await acquire(kind, passing, signal);
        if (!passing) onUse();
        try {
          return await start(member.connection, release);
        } catch (error) {
          if (!isRefusal(error) || !member.connection.isOpen()) {
            release();
            throw error;
          }
          // One less than what is open now is what this server allows (`MaxSessions`).
          member.limit = Math.max(1, Math.min(member.limit, member.open - 1));
          const alone = member.open === 1;
          release();
          // A server that opens no session at all has nothing to wait for.
          if (alone) throw new KodaError('host.busy');
        }
      }
    },
    used: () =>
      members.reduce((sum, { open, passing }) => sum + open - passing, 0) +
      waiting.filter(({ passing }) => !passing).length,
    end,
  };
}

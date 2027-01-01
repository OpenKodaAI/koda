import type { Db } from '../db';
import { createTokenBucket, type Clock } from '../kernel';
import { RELAY_SOURCE } from './source';

/** Counters and blocks of L24 §5.7. The counters live in memory and the blocks in the database. */

const MINUTE = 60_000;
export const LIMITS = {
  claimsPerMinute: 5,
  failedClaimsPerHour: 20,
  handshakes: 10,
  /** All devices of a relay are one source, because it says no address. */
  relayHandshakes: 30,
  handshakeWindowMs: 10 * MINUTE,
  blockMs: 15 * MINUTE,
  /** First messages of a blocked source that are read all the same. One costs about 2 ms. */
  whileBlocked: { perSecond: 20, burst: 40 },
  /**
   * The same for a relay, whose source is everybody together. It lets 20 sockets of one address in
   * each second, so nobody can use this up before the four places at the relay (R4894).
   */
  relayWhileBlocked: { perSecond: 100, burst: 200 },
  /** Sources that are remembered. The one that was quiet the longest is forgotten first. */
  sources: 1_024,
  /** Until a new pairing starts on this computer, so the time only has to be far away. */
  pairingLockMs: 366 * 24 * 60 * MINUTE,
} as const;

/** Times within a window for each key, with a limit on both. */
function createTally(clock: Clock, windowMs: number, keepPerKey: number) {
  const seen = new Map<string, number[]>();
  const recent = (key: string) => (seen.get(key) ?? []).filter((at) => at > clock.now() - windowMs);
  return {
    count: (key: string) => recent(key).length,
    add(key: string): number {
      const times = [...recent(key), clock.now()].slice(-keepPerKey);
      seen.delete(key);
      seen.set(key, times);
      if (seen.size > LIMITS.sources) {
        const [oldest] = seen.keys();
        if (oldest !== undefined) seen.delete(oldest);
      }
      return times.length;
    },
    forget: (key: string) => void seen.delete(key),
    get size() {
      return seen.size;
    },
  };
}

export function createLimits(deps: { db: Db; clock: Clock }) {
  const { db, clock } = deps;
  const claims = createTally(clock, MINUTE, LIMITS.claimsPerMinute + 1);
  const failedClaims = createTally(clock, 60 * MINUTE, LIMITS.failedClaimsPerHour + 1);
  const handshakes = createTally(clock, LIMITS.handshakeWindowMs, LIMITS.relayHandshakes);
  const whileBlocked = createTokenBucket(clock, LIMITS.whileBlocked);
  const relayWhileBlocked = createTokenBucket(clock, LIMITS.relayWhileBlocked);
  const ALL = 'all';

  const until = db.conn.prepare('select until from remote_blocks where subject = ?').pluck();
  const isBlocked = (subject: string) => Number(until.get(subject) ?? 0) > clock.now();
  function block(subject: string, ms: number, reason: 'handshake_failures' | 'pairing_failures') {
    db.write(({ conn }) => {
      conn
        .prepare(
          `insert into remote_blocks (subject, until, reason) values (?, ?, ?)
           on conflict (subject) do update set until = excluded.until, reason = excluded.reason`,
        )
        .run(subject, clock.now() + ms, reason);
      conn.prepare('delete from remote_blocks where until <= ?').run(clock.now());
      conn
        .prepare(
          `delete from remote_blocks where subject <> 'pairing' and subject not in (
             select subject from remote_blocks where subject <> 'pairing' order by until desc limit ?)`,
        )
        .run(LIMITS.sources);
    });
  }

  const blocked = (source: string | null) => source !== null && isBlocked(`src:${source}`);
  return {
    /** A block is for strangers. The key of an active device comes in all the same (R4786). */
    blocked,
    /** False when this blocked source said too much already to look for a device in it. */
    mayGreet(source: string | null): boolean {
      if (source === null || !blocked(source)) return true;
      const bucket = source === RELAY_SOURCE ? relayWhileBlocked : whileBlocked;
      return bucket(source) === null;
    },
    /**
     * A handshake that proved nothing: noise, or a key that is unknown, expired or revoked. The
     * result says whether it is worth a line in the audit, so that a flood cannot fill the disk.
     */
    handshakeFailed(source: string | null): boolean {
      if (source === null) return handshakes.add(ALL) < LIMITS.handshakes;
      // The first ones were enough to tell, and a block has an end.
      if (blocked(source)) return false;
      const most = source === RELAY_SOURCE ? LIMITS.relayHandshakes : LIMITS.handshakes;
      if (handshakes.add(source) >= most) {
        handshakes.forget(source);
        block(`src:${source}`, LIMITS.blockMs, 'handshake_failures');
      }
      return true;
    },
    /** False when this source claimed too often. */
    mayClaim(source: string | null): boolean {
      return source === null || claims.add(source) <= LIMITS.claimsPerMinute;
    },
    pairingLocked: () => isBlocked('pairing'),
    claimFailed(): void {
      if (failedClaims.add(ALL) > LIMITS.failedClaimsPerHour)
        block('pairing', LIMITS.pairingLockMs, 'pairing_failures');
    },
    /** The user starts a new pairing on this computer. */
    unlockPairing(): void {
      failedClaims.forget(ALL);
      handshakes.forget(RELAY_SOURCE);
      db.write(({ conn }) => {
        conn
          .prepare("delete from remote_blocks where subject in ('pairing', ?)")
          .run(`src:${RELAY_SOURCE}`);
      });
    },
    get remembered() {
      return handshakes.size + claims.size;
    },
  };
}
export type Limits = ReturnType<typeof createLimits>;

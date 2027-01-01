import type { Clock } from '../kernel';

/**
 * Connections that nobody knows yet (L24 §5.7, R4785). A room has a limit, and each source has a
 * share of it. A new one that finds no place takes the place of the oldest: of its own source when
 * that has its share, else of the source that holds the most. The oldest had `keepMs` for itself
 * before that, so a flood cannot cut a phone that is on its way. While nobody was there that long,
 * the new one is refused.
 */
export interface Room {
  /**
   * `drop` closes the connection. The result takes it off the list, once it is known or gone.
   * Undefined: there is no place.
   */
  enter(source: string | null, drop: () => void): (() => void) | undefined;
  readonly size: number;
}
export interface RoomRule {
  limit: number;
  /** For one source. When nobody knows the sources, everybody is one and may have all places. */
  share: number;
  keepMs: number;
}

export function createRoom(clock: Clock, { limit, share, keepMs }: RoomRule): Room {
  const waiting = new Set<{ source: string | null; at: number; drop: () => void }>();
  /** Who has to go for one of this source, or nobody. The set is in the order of arrival. */
  function inTheWay(source: string | null) {
    const counts = new Map<string | null, number>();
    for (const one of waiting) counts.set(one.source, (counts.get(one.source) ?? 0) + 1);
    if ((counts.get(source) ?? 0) >= (source === null ? limit : share))
      return [...waiting].find((one) => one.source === source);
    if (waiting.size < limit) return undefined;
    const most = Math.max(...counts.values());
    return [...waiting].find((one) => counts.get(one.source) === most);
  }
  return {
    enter(source, drop) {
      const old = inTheWay(source);
      if (old) {
        if (clock.now() - old.at < keepMs) return undefined;
        waiting.delete(old);
        old.drop();
      }
      const one = { source, at: clock.now(), drop };
      waiting.add(one);
      return () => void waiting.delete(one);
    },
    get size() {
      return waiting.size;
    },
  };
}

/** One room for each step, so that nobody of an earlier step can push out one of a later step. */
export const ROOMS = {
  /** TCP and TLS. A phone is here for some milliseconds. */
  silent: { limit: 64, share: 32, keepMs: 0 },
  /** A WebSocket that did not say who it is, or is nobody that Koda knows. */
  upgraded: { limit: 256, share: 64, keepMs: 1_000 },
  /** The key is or was one of a device, and its owner has to show that they have it. */
  named: { limit: 256, share: 64, keepMs: 1_000 },
} as const satisfies Record<string, RoomRule>;

export const createRooms = (clock: Clock) => ({
  silent: createRoom(clock, ROOMS.silent),
  upgraded: createRoom(clock, ROOMS.upgraded),
  named: createRoom(clock, ROOMS.named),
});
export type Rooms = ReturnType<typeof createRooms>;

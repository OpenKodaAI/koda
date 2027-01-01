/**
 * Where this shell came from (L24 §5.8). All rooms of a relay share one origin, so the room is part
 * of every name that the app keeps something under.
 */
export interface Place {
  /** The room, or the origin of a direct connection. */
  readonly id: string;
  /** The origin of the pairing: with the path of the room over a relay, without a path else. */
  readonly origin: string;
  readonly socketUrl: string;
}

const ROOM = /^\/r\/([A-Za-z0-9_-]{43})\//;

export function placeOf(address: Pick<URL, 'origin' | 'pathname'>): Place {
  const base = address.origin.replace(/^http/, 'ws');
  const [path, room] = ROOM.exec(address.pathname) ?? [];
  if (path === undefined || room === undefined)
    return { id: address.origin, origin: address.origin, socketUrl: `${base}/rpc` };
  return { id: room, origin: `${address.origin}${path}`, socketUrl: `${base}${path}rpc` };
}

export const nameAt = (place: Pick<Place, 'id'>, name: string): string =>
  `koda:${place.id}:${name}`;

import { createHash } from 'node:crypto';

/**
 * The name of the way from a host to one model server of the desktop, in the folder `run/` of the
 * host (L24b §5.15, R5037). Both sides know the origin of the server, so both find the same name and
 * nobody has to send it. It is short, because the path of a socket has at most 104 bytes.
 */
export const localWayName = (origin: string): string =>
  `provider-${createHash('sha256').update(origin, 'utf8').digest('hex').slice(0, 10)}`;

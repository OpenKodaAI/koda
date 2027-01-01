import { isIP } from 'node:net';

/** Where a socket comes from. It is kept in memory while the socket is a stranger, for its place. */

/** An IPv4 address in its IPv6 form is the same peer. */
const plain = (address: string) => /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1] ?? address;

export function isLoopback(address: string | undefined): boolean {
  const peer = plain(address ?? '');
  return peer === '::1' || (isIP(peer) === 4 && peer.startsWith('127.'));
}

/** One machine owns the last 64 bits of an IPv6 address and could take another for each socket. */
function network(address: string): string {
  const [head = '', tail] = address.toLowerCase().replace(/%.*$/, '').split('::');
  const groups = head ? head.split(':') : [];
  if (tail !== undefined) {
    const after = tail ? tail.split(':') : [];
    while (groups.length + after.length < 8) groups.push('0');
    groups.push(...after);
  }
  return groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ''))
    .join(':');
}

/**
 * Behind a proxy the last word of `X-Forwarded-For` is the proxy's own. The client can write the
 * others.
 */
export function sourceOf(
  peer: string | undefined,
  forwarded: string | undefined,
  behindProxy: boolean,
): string {
  const said = behindProxy ? forwarded?.split(',').at(-1)?.trim() : peer;
  const address = plain(said ?? '');
  const kind = isIP(address.replace(/%.*$/, ''));
  return kind === 6 ? network(address) : kind === 4 ? address : 'unknown';
}

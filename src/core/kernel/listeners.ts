/**
 * The TCP ports that Koda itself listens on. An agent may not reach them (L03 §5.11, L09 §5.11).
 * Linux can read them from the system; macOS and Windows tell nothing, so each listener names
 * itself when it opens and leaves when it closes (R5405).
 */
interface Listens {
  address(): { port: number } | string | null;
  on(event: 'listening' | 'close', done: () => void): unknown;
}

const open = new Set<Listens>();

/** Every server of the Core goes through here before it listens. */
export function ownListener<T extends Listens>(server: T): T {
  server.on('listening', () => open.add(server));
  server.on('close', () => open.delete(server));
  return server;
}

export const ownPorts = (): number[] =>
  [...open].flatMap((server) => {
    const address = server.address();
    return address && typeof address === 'object' ? [address.port] : [];
  });

/**
 * The longest name of a socket in bytes. Node cuts a longer one without a word, and two owners
 * would then share what is left of it. macOS and the BSDs have room for four bytes less.
 */
export const LONGEST_SOCKET = ['linux', 'win32'].includes(process.platform) ? 107 : 103;

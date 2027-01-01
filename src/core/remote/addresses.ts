import type { RemoteReach } from '@koda/contracts/views/remote';
import { KodaError } from '../kernel';
import { isLoopback } from './source';

/** Where Koda listens for each reach, and which names it answers to (L24 §5.1, §5.3). Pure. */

export interface ReachConfig {
  reach: RemoteReach;
  port: number;
  publicOrigin: string | null;
  tunnelClientHeader: string | null;
  relayUrl: string | null;
}

export interface Bind {
  address: string;
  tls: boolean;
  /** A computer without IPv6 has only the first one. */
  optional?: true;
}
const LOOPBACK: readonly Bind[] = [
  { address: '127.0.0.1', tls: false },
  { address: '::1', tls: false, optional: true },
];
/** The only addresses that others reach, and always with TLS. */
const EVERYWHERE: readonly Bind[] = [
  { address: '0.0.0.0', tls: true },
  { address: '::', tls: true, optional: true },
];

export interface Address {
  /** The one origin of the devices of this reach. */
  origin: string;
  /** Values of `Host` that are ours, in lower case. */
  hosts: readonly string[];
  /** Whether the browser of the device sees TLS. */
  secure: boolean;
}

/** The last check before a socket opens. No caller can skip it. */
export function assertBind(bind: Bind): void {
  if (!bind.tls && !isLoopback(bind.address)) throw new KodaError('remote.tls_required');
}
export const bindsOf = (reach: RemoteReach): readonly Bind[] =>
  reach === 'relay' ? [] : reach === 'lan' ? EVERYWHERE : LOOPBACK;

function originFrom(value: string | null): string {
  if (value === null) throw new KodaError('remote.invalid_origin');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new KodaError('remote.invalid_origin');
  }
  if (url.protocol === 'http:') throw new KodaError('remote.tls_required');
  const extra = url.username || url.password || url.search || url.hash;
  if (url.protocol !== 'https:' || extra) throw new KodaError('remote.invalid_origin');
  return url.origin;
}

/** Names that mean something else already. A tunnel cannot say its client there. */
const TAKEN = /^(host|origin|cookie|authorization|connection|upgrade|sec-.*)$/i;

/** Refuses a configuration that cannot work, before anything changes. */
export function checkReach(config: ReachConfig): void {
  const { publicOrigin, relayUrl, tunnelClientHeader: header } = config;
  if (publicOrigin !== null || config.reach === 'tunnel') {
    const origin = originFrom(publicOrigin);
    if (publicOrigin?.replace(/\/$/, '').toLowerCase() !== origin)
      throw new KodaError('remote.invalid_origin');
  }
  // A phone finds its room at the start of the path, so a relay has a name of its own.
  if (relayUrl !== null || config.reach === 'relay') {
    originFrom(relayUrl);
    if (relayUrl !== null && new URL(relayUrl).pathname !== '/')
      throw new KodaError('remote.invalid_origin');
  }
  if (header !== null && (!/^[A-Za-z0-9-]{1,64}$/.test(header) || TAKEN.test(header)))
    throw new KodaError('remote.invalid_origin');
}

/**
 * Whether a device that was paired through `own` stands at `at` (§5.2). A host knows its devices by
 * their relay alone, because its room is named after the list of them came.
 */
export function standsAt(own: string, at: string): boolean {
  return own === at || own === /^(https:\/\/[^/]+)\/r\/[^/]+\/$/.exec(at)?.[1];
}

/** The one name of this computer on its network. An address would change with the network. */
export function localName(hostname: string): string {
  const label = (hostname.split('.')[0] ?? '').toLowerCase();
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    throw new KodaError('remote.invalid_origin');
  return `${label}.local`;
}

/** Undefined for the reaches whose origin comes from their front: Tailscale and the relay. */
export function addressOf(
  config: ReachConfig,
  port: number,
  hostname: string,
): Address | undefined {
  switch (config.reach) {
    case 'local':
      return {
        origin: `http://localhost:${port.toString()}`,
        hosts: ['localhost', '127.0.0.1', '[::1]'].map((name) => `${name}:${port.toString()}`),
        secure: false,
      };
    case 'tunnel':
      return fronted(originFrom(config.publicOrigin));
    case 'lan': {
      const host = `${localName(hostname)}:${port.toString()}`;
      return { origin: `https://${host}`, hosts: [host], secure: true };
    }
    case 'tailscale':
    case 'relay':
      return undefined;
  }
}
/** The address of a front that ends TLS and passes the name on. */
export const fronted = (origin: string): Address => ({
  origin,
  hosts: [new URL(origin).host],
  secure: true,
});

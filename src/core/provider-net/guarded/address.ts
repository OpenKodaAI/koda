import { KodaError } from '../../kernel';
import { systemResolver, type HostResolver } from '../egress';
import { METADATA_HOSTNAMES, bareHost, classifyAddress } from '@koda/contracts/security/ip';
import type { ConsumerPolicy, GuardedConsumer } from './consumers';

/**
 * The fixed address rules of `net.guardedFetch` (L03 §5.11): `http`/`https` only, no userinfo, a
 * consumer port, every A/AAAA answer global unicast (an IPv6 form embedding a refused IPv4 is
 * refused, `ip.ts`), metadata names refused before DNS. The one exception is the `web-fetch`
 * loopback rule: the exact loopback address and port of a listener the session's own job holds on
 * the local target, never a Koda port and never after a redirect from a non-loopback hop.
 */

/** One TCP listener: its bound address (as `/proc/net/tcp{,6}` shows it) and port. */
export interface Listener {
  inode: string;
  address: string;
  port: number;
}

/**
 * Listeners on this machine (T's Workspace, L08 §5.7): those owned by one session's running shell
 * jobs (and their descendants), and every listener whoever owns it. `all` lets the loopback rule
 * refuse a port another process also listens on (L03 §5.11; adv-m3 tools #4).
 */
export interface SessionPorts {
  forSession(sessionId: string): Promise<readonly Listener[]>;
  all(): Promise<readonly Listener[]>;
}

/** Ports Koda itself listens on (dev attach, the remote server, OAuth redirect listeners). */
export interface KodaPorts {
  list(): readonly number[] | Promise<readonly number[]>;
}

/** `media_allowlist` (L03 §5.10): host plus optional path prefix. */
export interface MediaAllowlist {
  source(url: URL): 'default' | 'user' | null;
}

export interface TargetContext {
  consumer: GuardedConsumer;
  policy: ConsumerPolicy;
  /** The calling session (the `web-fetch` loopback rule). */
  sessionId: string | undefined;
  /** The run's execution target is this machine (L00 §4.8). */
  local: boolean;
  /**
   * This hop was reached by a redirect from a hop that was not itself a loopback target: the
   * loopback exception never applies then (a public page cannot 302 the fetch to the session's
   * dev server, adv-m3 tools #4).
   */
  afterRemoteHop?: boolean;
}

export interface CheckedTarget {
  host: string;
  port: number;
  /** The checked address the socket connects to. */
  address: string;
  /** Reached through the loopback exception (never proxied, never taints, L08 §5.5). */
  loopback: boolean;
}

export interface AddressDeps {
  resolver: HostResolver;
  sessionPorts: SessionPorts;
  kodaPorts: KodaPorts;
}

export function blocked(detail: string): KodaError {
  return new KodaError('net.ssrf_blocked', { detail });
}

export function portOf(url: URL): number {
  if (url.port !== '') return Number(url.port);
  return url.protocol === 'https:' ? 443 : 80;
}

/** The checks that need no DNS: scheme, userinfo, metadata names. */
export function checkShape(url: URL, policy: Pick<ConsumerPolicy, 'httpsOnly'>): void {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new KodaError('net.blocked_scheme', { detail: 'scheme' });
  }
  if (policy.httpsOnly && url.protocol !== 'https:') {
    throw new KodaError('net.blocked_scheme', { detail: 'https only' });
  }
  if (url.username !== '' || url.password !== '') throw blocked('userinfo');
  if (METADATA_HOSTNAMES.has(normalise(url.hostname))) throw blocked('metadata host');
}

function normalise(host: string): string {
  return bareHost(host).toLowerCase().replace(/\.$/, '');
}

/** A listener address in the form the rule compares (`::1`, `::`, `127.0.0.1`, `0.0.0.0`). */
export function canonicalAddress(address: string): string {
  const bare = bareHost(address).toLowerCase();
  if (!bare.includes(':')) return bare;
  const parts = bare.split(':');
  if (parts.length === 8 && parts.every((p) => /^[0-9a-f]{1,4}$/.test(p))) {
    const n = parts.map((p) => Number.parseInt(p, 16));
    if (n.every((x) => x === 0)) return '::';
    if (n.slice(0, 7).every((x) => x === 0) && n[7] === 1) return '::1';
    // IPv4-mapped (`::ffff:a.b.c.d` as eight groups)
    if (n.slice(0, 5).every((x) => x === 0) && n[5] === 0xffff) {
      const hi = n[6] ?? 0;
      const lo = n[7] ?? 0;
      return [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');
    }
  }
  if (bare === '0:0:0:0:0:0:0:0') return '::';
  return bare;
}

/** True when a socket bound to `bound` accepts a connection to `target` (exact or wildcard). */
function accepts(bound: string, target: string): boolean {
  const b = canonicalAddress(bound);
  if (b === target) return true;
  // `::` (dual stack, Node's default) also accepts IPv4; `0.0.0.0` only IPv4.
  if (b === '::') return true;
  return b === '0.0.0.0' && !target.includes(':');
}

/** The loopback literals a name may connect to, in the order they are tried. */
function loopbackCandidates(host: string): string[] {
  if (host === 'localhost') return ['127.0.0.1', '::1'];
  if (host === '127.0.0.1' || host === '::1') return [host];
  return [];
}

/**
 * The `web-fetch` loopback exception (L03 §5.11, L08 AC 26; adv-m3 tools #4): the URL names a
 * loopback literal or `localhost`, the run is on this machine, the hop was not reached by a
 * redirect from a non-loopback hop, the port is not a Koda port, and a listener owned by the
 * session's own job accepts the exact address connected to — with no listener of any other
 * process on that address and port. The socket connects to that exact address.
 */
async function loopbackTarget(
  host: string,
  port: number,
  ctx: TargetContext,
  deps: AddressDeps,
): Promise<CheckedTarget | undefined> {
  const candidates = loopbackCandidates(host);
  if (candidates.length === 0) return undefined;
  if (ctx.consumer !== 'web-fetch' || !ctx.local || ctx.sessionId === undefined) return undefined;
  if (ctx.afterRemoteHop === true) return undefined;
  if ((await deps.kodaPorts.list()).includes(port)) return undefined;
  const owned = (await deps.sessionPorts.forSession(ctx.sessionId)).filter((l) => l.port === port);
  if (owned.length === 0) return undefined;
  const everyone = (await deps.sessionPorts.all()).filter((l) => l.port === port);
  for (const address of candidates) {
    const inodes = (listeners: readonly Listener[]) =>
      new Set(listeners.filter((l) => accepts(l.address, address)).map((l) => l.inode));
    const mine = inodes(owned);
    if (mine.size === 0) continue;
    // Sharing descriptors across processes must not hide a foreign SO_REUSEPORT listener.
    const all = inodes(everyone);
    if (all.size !== mine.size || [...all].some((id) => !mine.has(id))) return undefined;
    return { host, port, address, loopback: true };
  }
  return undefined;
}

/** Resolves and checks one hop; throws `net.ssrf_blocked` when any rule refuses it. */
export async function checkTarget(
  url: URL,
  ctx: TargetContext,
  deps: AddressDeps,
): Promise<CheckedTarget> {
  checkShape(url, ctx.policy);
  const host = normalise(url.hostname);
  const port = portOf(url);
  const exception = await loopbackTarget(host, port, ctx, deps);
  if (exception) return exception;
  if (!ctx.policy.ports.includes(port)) throw blocked('port');
  return publicTarget(host, port, deps.resolver);
}

/** Repository fetches bind the exact reviewed port and disable redirects in Git. */
export function pinRepository(url: URL, resolver: HostResolver = systemResolver) {
  checkShape(url, { httpsOnly: true });
  if (!portOf(url)) throw blocked('port');
  return publicTarget(normalise(url.hostname), portOf(url), resolver);
}

async function publicTarget(
  host: string,
  port: number,
  resolver: HostResolver,
): Promise<CheckedTarget> {
  let addresses: readonly string[];
  if (classifyAddress(host) !== undefined) addresses = [host];
  else {
    try {
      addresses = await resolver(host);
    } catch {
      throw new KodaError('net.unreachable', { detail: 'dns lookup failed' });
    }
  }
  if (addresses.length === 0) throw new KodaError('net.unreachable', { detail: 'no address' });
  // Every answer must be global: a mixed answer is a rebinding attempt.
  for (const answer of addresses) {
    if (classifyAddress(bareHost(answer)) !== 'global') throw blocked('address');
  }
  const first = bareHost(addresses[0] ?? '');
  return { host, port, address: first, loopback: false };
}

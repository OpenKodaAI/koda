import { lookup } from 'node:dns/promises';
import { COMPILED_EGRESS_HOSTS, LOCAL_DISCOVERY_TARGETS } from '@koda/contracts/providers/brands';
import { KodaError } from '../kernel';
import { METADATA_HOSTNAMES, bareHost, classifyAddress } from '@koda/contracts/security/ip';
import type { UserEndpointHosts } from './ports';
import { addressAllowed, type TargetTrust } from './url-policy';

/**
 * Egress allow-list and DNS pinning (L04 §7, L03 §5.11; M2 breakdown §4.1 rules 4 to 6).
 *
 * A request may reach only: the compiled hosts of `providers/brands.ts` (brand API hosts and
 * `models.dev`), the hosts of user-configured base URLs as stored (plus the base URL of a draft
 * being tested), and the loopback discovery literals. Any other host is refused **before DNS**.
 * An allowed host is resolved once; every address is checked by its trust level, and the socket is
 * then opened to that checked address literal (`transport.ts`), so DNS rebinding cannot swap it.
 */

/** Resolves a host name to address literals. Injected in tests (no DNS in tests). */
export type HostResolver = (host: string) => Promise<readonly string[]>;

export const systemResolver: HostResolver = async (host) => {
  const found = await lookup(host, { all: true, verbatim: true });
  return found.map((entry) => entry.address);
};

export interface EgressOptions {
  resolver: HostResolver;
  userHosts: UserEndpointHosts;
  /** Test builds only: the origin of `KODA_TEST_PROVIDER_BASE`, treated as a user host. */
  testBaseHost?: string | undefined;
  /** Compiled hosts; defaults to `COMPILED_EGRESS_HOSTS`. */
  compiledHosts?: readonly string[];
}

export interface PinnedTarget {
  /** Host name as written in the URL (lower case, IPv6 without brackets). */
  host: string;
  /** The checked address the socket connects to. */
  address: string;
  trust: TargetTrust;
}

const DISCOVERY_HOSTS: ReadonlySet<string> = new Set(
  LOCAL_DISCOVERY_TARGETS.map((t) => bareHost(new URL(t.baseUrl).hostname)),
);

function blocked(detail: string): KodaError {
  return new KodaError('provider.invalid_url', { detail });
}

export interface Egress {
  /** Classifies `host` without DNS; throws `provider.invalid_url` when it is not allowed. */
  trustOf(host: string, draftHost?: string): TargetTrust;
  /** Allow-list check, one lookup, address check of every answer; returns the pinned address. */
  pin(host: string, draftHost?: string): Promise<PinnedTarget>;
}

export function createEgress(options: EgressOptions): Egress {
  const compiled = new Set((options.compiledHosts ?? COMPILED_EGRESS_HOSTS).map(normalise));
  const testBase = options.testBaseHost ? normalise(options.testBaseHost) : undefined;

  function trustOf(rawHost: string, draftHost?: string): TargetTrust {
    const host = normalise(rawHost);
    if (METADATA_HOSTNAMES.has(host)) throw blocked('metadata host');
    if (DISCOVERY_HOSTS.has(host)) return 'discovery';
    // A compiled vendor host stays `compiled` (global addresses only) even when a user endpoint
    // names it too.
    if (compiled.has(host)) return 'compiled';
    if (host === testBase) return 'user';
    if (draftHost !== undefined && host === normalise(draftHost)) return 'user';
    if (options.userHosts.hosts().some((h) => normalise(h) === host)) return 'user';
    throw blocked('host not on the egress allow-list');
  }

  async function pin(rawHost: string, draftHost?: string): Promise<PinnedTarget> {
    const host = normalise(rawHost);
    const trust = trustOf(host, draftHost);
    let addresses: readonly string[];
    if (classifyAddress(host) !== undefined) addresses = [host];
    else {
      try {
        addresses = await options.resolver(host);
      } catch {
        throw new KodaError('provider.unreachable', { detail: 'dns lookup failed' });
      }
    }
    if (addresses.length === 0)
      throw new KodaError('provider.unreachable', { detail: 'no address' });
    // Every answer must pass, not just the first: a mixed answer is a rebinding attempt.
    for (const address of addresses) {
      if (!addressAllowed(bareHost(address), trust)) throw blocked('resolved address refused');
    }
    const first = addresses[0];
    if (first === undefined) throw new KodaError('provider.unreachable', { detail: 'no address' });
    return { host, address: bareHost(first), trust };
  }

  return { trustOf, pin };
}

function normalise(host: string): string {
  return bareHost(host).toLowerCase().replace(/\.$/, '');
}

import { fail } from './kernel';

/**
 * The command half of L04 §7's base-URL policy on the mock Core, matching the real Core's
 * `core/providers/urls.ts` (contract parity, L28 §5.4): `provider.invalid_url` for a non-`http(s)`
 * scheme, userinfo, a query or fragment, or a host that is never allowed even when the user chose
 * it (link-local, `0.0.0.0/8`, cloud metadata, also as IPv4-mapped or NAT64); `provider.insecure_url`
 * for a public `http` URL used with a key.
 */

type HostClass = 'loopback' | 'private' | 'public' | 'never';

const METADATA_V4 = new Set(['100.100.100.200', '168.63.129.16']);
const METADATA_NAMES = new Set(['metadata.google.internal', 'metadata', 'instance-data']);

function v4Octets(host: string): number[] | undefined {
  const parts = host.split('.');
  if (parts.length !== 4) return undefined;
  const octets = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return octets.every((o) => o >= 0 && o <= 255) ? octets : undefined;
}

function v6Groups(host: string): number[] | undefined {
  if (!/^[0-9a-f:]+$/.test(host) || host.split('::').length > 2) return undefined;
  const [head = '', rest] = host.split('::');
  const parse = (s: string) => (s === '' ? [] : s.split(':').map((g) => parseInt(g, 16)));
  const a = parse(head);
  const b = rest === undefined ? [] : parse(rest);
  const fill = 8 - a.length - b.length;
  if ((rest === undefined && fill !== 0) || fill < 0) return undefined;
  const groups = [...a, ...Array<number>(fill).fill(0), ...b];
  return groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : undefined;
}

function classifyV4(o: number[]): HostClass {
  const [a = 0, b = 0] = o;
  if (a === 0 || (a === 169 && b === 254) || METADATA_V4.has(o.join('.'))) return 'never';
  if (a === 127) return 'loopback';
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 'private';
  if (a === 100 && b >= 64 && b <= 127) return 'private';
  return 'public';
}

function classifyV6(g: number[]): HostClass {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = g;
  if (g.every((x) => x === 0)) return 'never';
  if (g.slice(0, 7).every((x) => x === 0) && g7 === 1) return 'loopback';
  if ((g0 & 0xffc0) === 0xfe80) return 'never';
  const mapped = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff;
  const nat64 = g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0;
  if (mapped || nat64) return classifyV4([g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff]);
  return 'public';
}

/** The class of a URL host (`hostname` as `URL` gives it: IPv6 in brackets). */
export function classifyHost(hostname: string): HostClass {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  const v4 = v4Octets(host);
  if (v4) return classifyV4(v4);
  const v6 = v6Groups(host);
  if (v6) return classifyV6(v6);
  if (host.includes(':') || METADATA_NAMES.has(host)) return 'never';
  if (host === 'localhost' || host.endsWith('.localhost')) return 'loopback';
  if (host.endsWith('.local')) return 'private';
  return 'public';
}

/** A base URL as stored (trailing slashes removed), or `provider.invalid_url`. */
export function checkBaseUrl(value: unknown): string {
  if (typeof value !== 'string') fail('provider.invalid_url');
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    fail('provider.invalid_url', value);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') fail('provider.invalid_url', 'scheme');
  if (url.username || url.password) fail('provider.invalid_url', 'userinfo');
  if (url.hostname === '' || url.search !== '' || url.hash !== '')
    fail('provider.invalid_url', 'host');
  if (classifyHost(url.hostname) === 'never') fail('provider.invalid_url', 'address');
  return url.toString().replace(/\/+$/, '');
}

/** A key may be sent to `baseUrl` (L04 §7): a public `http` URL is `provider.insecure_url`. */
export function assertKeyAllowed(baseUrl: string): void {
  const url = new URL(baseUrl);
  if (url.protocol === 'http:' && classifyHost(url.hostname) === 'public')
    fail('provider.insecure_url');
}

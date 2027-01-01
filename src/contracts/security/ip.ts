/**
 * IP address classification for the base-URL policy and the pinned resolver (L04 §7, L03 §5.11;
 * M2 breakdown §4.1 rule 5). Pure functions over address literals: an IPv6 form that embeds an IPv4
 * address (IPv4-mapped, IPv4-compatible, NAT64, 6to4, Teredo) is classified by the embedded address,
 * so `::ffff:169.254.169.254` is as blocked as `169.254.169.254`.
 */

export type AddressClass =
  | 'loopback'
  | 'private' // RFC 1918, IPv6 ULA fc00::/7
  | 'cgnat' // 100.64.0.0/10 (Tailscale)
  | 'link-local' // 169.254.0.0/16, fe80::/10 (never allowed)
  | 'metadata' // cloud metadata addresses (never allowed)
  | 'unspecified' // 0.0.0.0/8, :: (never allowed)
  | 'special' // other IANA special-purpose ranges: multicast, reserved, benchmarking, broadcast…
  | 'global';

/** Classes refused for every target, user-configured or not (L03 §5.11 "never exempt"). */
export const NEVER_ALLOWED: ReadonlySet<AddressClass> = new Set([
  'link-local',
  'metadata',
  'unspecified',
]);

/** Classes where plain `http` may carry a key (L04 §7): loopback, RFC 1918, Tailscale. */
export const CLEARTEXT_OK: ReadonlySet<AddressClass> = new Set(['loopback', 'private', 'cgnat']);

/** Cloud metadata addresses outside link-local (AWS IPv6, Azure wire server, Alibaba, Oracle). */
const METADATA_V4 = new Set(['168.63.129.16', '100.100.100.200', '192.0.0.192']);
const METADATA_V6 = ['fd00:ec2::254'];

/** Host names of cloud metadata services, refused by name before any lookup. */
export const METADATA_HOSTNAMES: ReadonlySet<string> = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
  'instance-data.ec2.internal',
]);

export function parseIPv4(text: string): number[] | undefined {
  const parts = text.split('.');
  if (parts.length !== 4) return undefined;
  const bytes: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return undefined;
    const n = Number(part);
    if (n > 255) return undefined;
    bytes.push(n);
  }
  return bytes;
}

/** Eight 16-bit groups, or `undefined`. Accepts `[…]`, a zone id and a trailing dotted IPv4. */
export function parseIPv6(input: string): number[] | undefined {
  let text = input.startsWith('[') && input.endsWith(']') ? input.slice(1, -1) : input;
  const zone = text.indexOf('%');
  if (zone !== -1) text = text.slice(0, zone);
  if (!text.includes(':')) return undefined;
  const lastColon = text.lastIndexOf(':');
  const last = text.slice(lastColon + 1);
  if (last.includes('.')) {
    const v4 = parseIPv4(last);
    if (!v4) return undefined;
    const [a = 0, b = 0, c = 0, d = 0] = v4;
    text = `${text.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return undefined;
  const groups = (s: string): number[] | undefined => {
    if (s === '') return [];
    const out: number[] = [];
    for (const g of s.split(':')) {
      if (!/^[0-9a-f]{1,4}$/i.test(g)) return undefined;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const head = groups(halves[0] ?? '');
  const rest = halves.length === 2 ? groups(halves[1] ?? '') : [];
  if (!head || !rest) return undefined;
  const explicit = head.length + rest.length;
  if (halves.length === 1 ? explicit !== 8 : explicit > 7) return undefined;
  return [...head, ...new Array<number>(8 - explicit).fill(0), ...rest];
}

function inV4(bytes: number[], base: [number, number, number, number], bits: number): boolean {
  const value = bytes.reduce((acc, b) => (acc << 8) | b, 0) >>> 0;
  const net = base.reduce((acc, b) => (acc << 8) | b, 0) >>> 0;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (value & mask) >>> 0 === (net & mask) >>> 0;
}

export function classifyIPv4(bytes: number[]): AddressClass {
  const text = bytes.join('.');
  if (METADATA_V4.has(text) || text === '169.254.169.254' || text === '169.254.170.2')
    return 'metadata';
  if (inV4(bytes, [0, 0, 0, 0], 8)) return 'unspecified';
  if (inV4(bytes, [127, 0, 0, 0], 8)) return 'loopback';
  if (inV4(bytes, [169, 254, 0, 0], 16)) return 'link-local';
  if (
    inV4(bytes, [10, 0, 0, 0], 8) ||
    inV4(bytes, [172, 16, 0, 0], 12) ||
    inV4(bytes, [192, 168, 0, 0], 16)
  )
    return 'private';
  if (inV4(bytes, [100, 64, 0, 0], 10)) return 'cgnat';
  const special: [[number, number, number, number], number][] = [
    [[192, 0, 0, 0], 24],
    [[192, 0, 2, 0], 24],
    [[198, 18, 0, 0], 15],
    [[198, 51, 100, 0], 24],
    [[203, 0, 113, 0], 24],
    [[224, 0, 0, 0], 4],
    [[240, 0, 0, 0], 4],
  ];
  return special.some(([base, bits]) => inV4(bytes, base, bits)) ? 'special' : 'global';
}

/** The IPv4 address an IPv6 form carries, if any (mapped, compatible, NAT64, 6to4, Teredo). */
export function embeddedIPv4(g: number[]): number[] | undefined {
  return embedded(g)?.v4;
}

/**
 * The embedded IPv4 and whether the form is IPv4-mapped (`::ffff:a.b.c.d`, this host's own IPv4
 * stack) rather than translated (compatible, NAT64, 6to4, Teredo: through a translator, maybe on
 * another machine).
 */
function embedded(g: number[]): { v4: number[]; mapped: boolean } | undefined {
  const v4 = (hi: number, lo: number) => [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];
  const zero = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  const [g0 = 0, g1 = 0, g2 = 0, , , g5 = 0, g6 = 0, g7 = 0] = g;
  if (zero(0, 5) && g5 === 0xffff) return { v4: v4(g6, g7), mapped: true }; // ::ffff:0:0/96
  const translated = (bytes: number[]) => ({ v4: bytes, mapped: false });
  if (zero(0, 6) && (g6 !== 0 || g7 > 1)) return translated(v4(g6, g7)); // ::a.b.c.d, compatible
  if (g0 === 0x64 && g1 === 0xff9b && zero(2, 6)) return translated(v4(g6, g7)); // NAT64 /96
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 1) return translated(v4(g6, g7)); // local NAT64
  if (g0 === 0x2002) return translated(v4(g1, g2)); // 2002::/16, 6to4
  if (g0 === 0x2001 && g1 === 0) return translated(v4(g6 ^ 0xffff, g7 ^ 0xffff)); // Teredo
  return undefined;
}

const METADATA_V6_GROUPS = METADATA_V6.map((m) => parseIPv6(m)?.join(':'));

export function classifyIPv6(g: number[]): AddressClass {
  if (METADATA_V6_GROUPS.includes(g.join(':'))) return 'metadata';
  const inner = embedded(g);
  if (inner) {
    const cls = classifyIPv4(inner.v4);
    // A translated form uses the embedded address only to deny (L04 §7): it is never local
    // (no cleartext key, no discovery); a global one stays global (a DNS64 answer for a vendor).
    if (inner.mapped || NEVER_ALLOWED.has(cls) || cls === 'global') return cls;
    return 'special';
  }
  const [g0 = 0, g1 = 0] = g;
  if (g.every((x) => x === 0)) return 'unspecified';
  if (zeroBefore(g, 7) && g[7] === 1) return 'loopback';
  if ((g0 & 0xffc0) === 0xfe80) return 'link-local';
  if ((g0 & 0xfe00) === 0xfc00) return 'private';
  if ((g0 & 0xff00) === 0xff00) return 'special'; // multicast
  if (g0 === 0x2001 && g1 === 0x0db8) return 'special'; // documentation
  if ((g0 & 0xe000) !== 0x2000) return 'special'; // outside global unicast 2000::/3
  return 'global';
}

function zeroBefore(g: number[], n: number): boolean {
  return g.slice(0, n).every((x) => x === 0);
}

/** Classifies an address literal; `undefined` when `text` is not one (a host name). */
export function classifyAddress(text: string): AddressClass | undefined {
  const v4 = parseIPv4(text);
  if (v4) return classifyIPv4(v4);
  const v6 = parseIPv6(text);
  if (v6) return classifyIPv6(v6);
  return undefined;
}

export function isIpLiteral(host: string): boolean {
  return classifyAddress(host) !== undefined;
}

/** Strips the brackets a URL puts around an IPv6 host. */
export function bareHost(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

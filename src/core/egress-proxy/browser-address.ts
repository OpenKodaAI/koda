import {
  NEVER_ALLOWED,
  classifyAddress,
  embeddedIPv4,
  parseIPv6,
} from '@koda/contracts/security/ip';

/**
 * What a browser may do with a resolved address (L23 §5.1). `never` follows L03 §5.11: link-local,
 * metadata and unspecified addresses have no exception, whatever the person allowed.
 */
export type BrowserAddress = 'open' | 'private' | 'never';

/** `::ffff:127.0.0.1` and `127.0.0.1` are the same socket. */
function plain(address: string): string {
  const groups = parseIPv6(address);
  if (!groups) return address;
  const mapped = groups.slice(0, 5).every((x) => x === 0) && groups[5] === 0xffff;
  const inner = mapped ? embeddedIPv4(groups) : undefined;
  return inner ? inner.join('.') : groups.map((x) => x.toString(16)).join(':');
}

export interface Judged {
  kind: BrowserAddress;
  /** A listener of this computer answers there. A port of Koda is refused on it. */
  local: boolean;
}

export function judgeAddress(address: string, own: ReadonlySet<string>): Judged {
  const kind = classifyAddress(address);
  if (kind === undefined || NEVER_ALLOWED.has(kind)) return { kind: 'never', local: false };
  const mine = new Set([...own].map(plain)).has(plain(address));
  const local = mine || kind === 'loopback';
  return { kind: local || kind !== 'global' ? 'private' : 'open', local };
}

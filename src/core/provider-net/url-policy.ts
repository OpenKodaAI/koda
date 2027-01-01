import { KodaError } from '../kernel';
import {
  CLEARTEXT_OK,
  METADATA_HOSTNAMES,
  NEVER_ALLOWED,
  bareHost,
  classifyAddress,
  type AddressClass,
} from '@koda/contracts/security/ip';

/**
 * The base-URL policy for user-configured endpoints (custom and LAN `local` connections; L04 §7,
 * L03 §5.11; M2 breakdown §4.1 rule 5). The user chose the host, so the private-address rule does
 * not apply; still always: `http(s)` only, no userinfo, never link-local, cloud metadata or
 * `0.0.0.0/8` (also through IPv4-mapped and NAT64 forms), and a key never travels over plain
 * `http` to a public host. The same address rules run again on every resolved address at send time
 * (`resolve.ts`), so a name cannot pass here and resolve to a blocked address later.
 */

export const BASE_URL_MAX = 2_048;

export interface CheckedBaseUrl {
  /** Normalised URL without a trailing slash (`http://192.168.1.5:1234/v1`). */
  url: string;
  origin: string;
  /** Host as the URL parser canonicalised it, IPv6 without brackets. */
  host: string;
  /** Class of the host when it is an address literal; `undefined` for a name. */
  addressClass: AddressClass | undefined;
  /** A loopback literal or a `localhost` name (local discovery matches on it, L04 §5.7). */
  loopback: boolean;
}

function invalid(reason: string): KodaError {
  return new KodaError('provider.invalid_url', { detail: reason });
}

/** `.local` (mDNS) and `localhost` names count as local for the `http` rule (L04 §7). */
function isLocalName(host: string): boolean {
  return host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local');
}

/**
 * Checks a base URL the user typed. `hasKey`: the connection sends an API key, so plain `http` is
 * allowed only for loopback, RFC 1918, `.local` and `100.64.0.0/10` hosts (`provider.insecure_url`).
 * Throws `provider.invalid_url` for anything else that is refused.
 */
export function checkBaseUrl(raw: string, options: { hasKey: boolean }): CheckedBaseUrl {
  if (raw.length === 0 || raw.length > BASE_URL_MAX) throw invalid('length');
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw invalid('unparsable');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw invalid('scheme');
  if (url.username !== '' || url.password !== '') throw invalid('userinfo');
  if (url.hash !== '') throw invalid('fragment');
  // Paths are appended to the base URL (`/models`): a query would end up in the middle.
  if (url.search !== '') throw invalid('query');
  const host = bareHost(url.hostname).toLowerCase();
  if (host === '') throw invalid('host');
  const addressClass = classifyAddress(host);
  if (addressClass !== undefined && NEVER_ALLOWED.has(addressClass)) throw invalid('address');
  if (addressClass === undefined && METADATA_HOSTNAMES.has(host.replace(/\.$/, '')))
    throw invalid('address');
  if (url.protocol === 'http:' && options.hasKey) {
    const local = addressClass !== undefined ? CLEARTEXT_OK.has(addressClass) : isLocalName(host);
    if (!local) throw new KodaError('provider.insecure_url', { detail: 'public http with a key' });
  }
  const path = url.pathname.replace(/\/+$/, '');
  return {
    url: `${url.origin}${path}`,
    origin: url.origin,
    host,
    addressClass,
    loopback:
      addressClass === 'loopback' ||
      (addressClass === undefined && (host === 'localhost' || host.endsWith('.localhost'))),
  };
}

/**
 * The address rule applied to each resolved address at send time. `user`: the never-allowed list
 * only; `compiled`: a compiled vendor host must resolve to a global address (a vendor name that
 * resolves into the LAN is an attack, L03 §5.11); `discovery`: loopback only (rule 6).
 */
export type TargetTrust = 'compiled' | 'user' | 'discovery';

export function addressAllowed(address: string, trust: TargetTrust): boolean {
  const cls = classifyAddress(address);
  if (cls === undefined || NEVER_ALLOWED.has(cls)) return false;
  if (trust === 'discovery') return cls === 'loopback';
  if (trust === 'compiled') return cls === 'global';
  return true;
}

/** A key may go over plain `http` only to these resolved addresses (L04 §7). */
export function cleartextKeyAllowed(address: string): boolean {
  const cls = classifyAddress(address);
  return cls !== undefined && CLEARTEXT_OK.has(cls);
}

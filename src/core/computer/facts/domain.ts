import { getDomain } from 'tldts';

function parsed(address: string): URL | null {
  try {
    const url = new URL(address);
    // The page that made a blob is in its origin, not in its host.
    return url.protocol === 'blob:' ? new URL(url.origin) : url;
  } catch {
    return null;
  }
}

/**
 * The domain that a grant holds (L23 §5.5, R4448): the registrable one, or the exact host when a name
 * has none. Sites of one hosting domain, such as `ada.github.io`, are apart. Null: an address
 * without a host, and no grant can name it.
 */
export function grantDomain(address: string): string | null {
  const url = parsed(address);
  if (!url || url.hostname === '') return null;
  return getDomain(url.hostname, { allowPrivateDomains: true }) ?? url.hostname;
}

/** Scheme, host and port, or null when the browser gives the document no origin of its own. */
export function originOf(address: string): string | null {
  const url = parsed(address);
  return url && (url.protocol === 'https:' || url.protocol === 'http:') ? url.origin : null;
}

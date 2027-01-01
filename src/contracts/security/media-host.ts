import type { MediaHost } from '../rpc/media';

/** Only a bare host is a grant. The URL parser converts IDNs to the same ASCII as image URLs. */
export function normaliseHost(raw: string): string | null {
  const value = raw.trim().replace(/\.$/, '');
  if (!value || /[/:@?#%\\\s]/.test(value)) return null;
  try {
    const host = new URL(`https://${value}/`).hostname;
    if (host.length > 253 || !/^[a-z0-9.-]+$/.test(host)) return null;
    if (host.split('.').some((label) => !label || label.length > 63)) return null;
    return host;
  } catch {
    return null;
  }
}

export function allowsImage(url: URL, grant: MediaHost): boolean {
  return (
    url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    url.hostname === grant.host &&
    (grant.pathPrefix === null || withinPrefix(url.pathname, grant.pathPrefix))
  );
}

/**
 * `path` is `prefix` or below it on a segment boundary (adv-m3 tools #20): `/u` admits `/u` and
 * `/u/x`, never `/uploads-evil`. A prefix that ends with `/` is a directory already.
 */
export function withinPrefix(path: string, prefix: string): boolean {
  if (!path.startsWith(prefix)) return false;
  return prefix.endsWith('/') || path.length === prefix.length || path[prefix.length] === '/';
}

import { withinPrefix } from '@koda/contracts/security/media-host';
export { withinPrefix };
import { KodaError } from '../../kernel';
import type { Db } from '../../db';
import type { MediaAllowlist } from './address';

/**
 * `media_allowlist` (L03 §2, §5.10) read per check: an `https` URL whose host is a row's host
 * exactly and, for a default row with a `path_prefix`, whose path starts with it. Rows change
 * from the Privacy settings, so nothing is cached.
 */
export function createMediaAllowlist(db: Db): MediaAllowlist {
  const byHost = db.conn.prepare('select source, path_prefix from media_allowlist where host = ?');
  return {
    source(url) {
      if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null;
      const row = byHost.get(url.hostname.toLowerCase()) as
        { source: 'default' | 'user'; path_prefix: string | null } | undefined;
      if (!row) return null;
      return row.path_prefix === null || withinPrefix(url.pathname, row.path_prefix)
        ? row.source
        : null;
    },
  };
}

export function applyMediaPolicy(list: MediaAllowlist, url: URL, blocked?: (host: string) => void) {
  const source = list.source(url);
  if (source === null) {
    blocked?.(url.hostname);
    throw new KodaError('net.ssrf_blocked', { detail: 'not on the media allow-list' });
  }
  if (source === 'default') url.search = '';
}

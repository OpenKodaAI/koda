import { createHash } from 'node:crypto';
import type { Db, WriteTx } from '../../db';
import type { Clock } from '../../kernel';
import type { SecretRedactor } from '../../secrets';

/**
 * `run_urls` (L09 §2, §5.15 effect 3): the exact URLs a `web_search` result or a person's message
 * named in a root run. While the session is tainted only these are fetched without asking; there
 * is no host exemption. The key is the sha256 of the normalised URL (scheme and host lower-cased,
 * default port and fragment removed); the stored `url` is redacted and only for display.
 */

export type RunUrlSource = 'search' | 'user';

const MAX_URL = 2_048;

/** The normalised form of an `http(s)` URL, or `null` for anything else. */
export function normaliseUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  // WHATWG URL parsing already lower-cases scheme and host and drops the default port.
  url.hash = '';
  return url.href;
}

export function urlHash(normalised: string): string {
  return createHash('sha256').update(normalised, 'utf8').digest('hex');
}

export interface RunUrls {
  /** Records each URL once per root run (first source wins); returns how many were new. */
  record(tx: WriteTx, rootRunId: string, urls: readonly string[], source: RunUrlSource): number;
  /** Whether the exact (normalised) URL was recorded for the root run. */
  has(rootRunId: string, url: string): boolean;
}

export function createRunUrls(deps: {
  db: Db;
  clock: Clock;
  redactor: Pick<SecretRedactor, 'redact'>;
}): RunUrls {
  const lookup = deps.db.conn.prepare(
    'select 1 from run_urls where root_run_id = ? and url_hash = ?',
  );

  function display(normalised: string): string {
    const url = new URL(normalised);
    url.username = '';
    url.password = '';
    return deps.redactor.redact(url.href).text.slice(0, MAX_URL);
  }

  return {
    record(tx, rootRunId, urls, source) {
      const insert = tx.conn.prepare(
        `insert into run_urls (root_run_id, url_hash, url, source, at) values (?, ?, ?, ?, ?)
         on conflict (root_run_id, url_hash) do nothing`,
      );
      let added = 0;
      for (const raw of urls) {
        const normalised = normaliseUrl(raw);
        if (normalised === null || normalised.length > 4_096) continue;
        const { changes } = insert.run(
          rootRunId,
          urlHash(normalised),
          display(normalised),
          source,
          deps.clock.now(),
        );
        added += changes;
      }
      return added;
    },
    has(rootRunId, url) {
      const normalised = normaliseUrl(url);
      if (normalised === null) return false;
      return lookup.get(rootRunId, urlHash(normalised)) !== undefined;
    },
  };
}

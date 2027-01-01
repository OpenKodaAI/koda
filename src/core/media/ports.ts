import type { Db } from '../db';
import type { Clock, Logger } from '../kernel';
import type { GuardedFetch } from '../provider-net';

/** What `core/media` needs (L03 §3, §5.10): the database, the guarded fetch and a cache folder. */
export interface MediaDeps {
  db: Db;
  clock: Clock;
  logger: Logger;
  /** `net.guardedFetch`; media uses consumer `image-proxy` only. */
  guarded: GuardedFetch;
  /** Injected randomness (AGENTS.md rule 4): `n` random bytes. */
  random(n: number): Uint8Array;
  /** `cache/img` under the data directory (24 h, keyed by the URL's hash). */
  cacheDir: string;
}

/** The answer to main's `media.fetchImage` (L01 §3.6, L03 §5.8 `koda-img`). */
export type FetchedImage =
  | { status: 'ok'; contentType: string; data: Uint8Array }
  | { status: 'blocked'; host: string }
  | { status: 'failed'; code: string };

import { createHash } from 'node:crypto';
import type { Db } from '../../db';
import type { Clock } from '../../kernel';
import { o200kCount } from './tokenizer';

/**
 * The two estimate caches of L07 §2 (raw o200k counts; calibration is applied by the caller):
 * `section_token_cache` by sha256 of the section text, LRU-trimmed to 20,000 rows, and
 * `message_token_estimates` by message id, for user messages only (their text never changes; an
 * edit supersedes it with a new id, L06). Agent text is counted by content through the section
 * cache: an agent message grows while it streams (adv-m3 renderer #4).
 */

export const SECTION_CACHE_MAX_ROWS = 20_000;
/** A hit refreshes the row's age at most this often, so a hot section costs no write per call. */
const TOUCH_AFTER_MS = 60 * 60 * 1_000;

export function sha256Hex(text: string | Uint8Array): string {
  return createHash('sha256').update(text).digest('hex');
}

export interface EstimateCaches {
  /** Raw count of a prompt section, through `section_token_cache`. */
  section(text: string): number;
  /** Raw count of a message's model-visible text, through `message_token_estimates`. */
  message(messageId: string, text: string): number;
}

export function estimateCaches(deps: {
  db: Db;
  clock: Clock;
  maxSectionRows?: number;
}): EstimateCaches {
  const { db, clock } = deps;
  const maxRows = deps.maxSectionRows ?? SECTION_CACHE_MAX_ROWS;

  const cachedSection = db.conn.prepare(
    'select estimate, created_at from section_token_cache where hash = ?',
  );
  const cachedMessage = db.conn.prepare(
    'select estimate from message_token_estimates where message_id = ?',
  );
  const section = (text: string): number => {
    if (text.length === 0) return 0;
    const hash = sha256Hex(text);
    const row = cachedSection.get(hash) as { estimate: number; created_at: number } | undefined;
    const now = clock.now();
    if (row) {
      if (now - row.created_at >= TOUCH_AFTER_MS) {
        db.write((tx) =>
          tx.conn
            .prepare('update section_token_cache set created_at = ? where hash = ?')
            .run(now, hash),
        );
      }
      return row.estimate;
    }
    const estimate = o200kCount(text);
    db.write((tx) => {
      tx.conn
        .prepare(
          `insert into section_token_cache (hash, estimate, provider_count, model_family, created_at)
           values (?, ?, null, null, ?) on conflict (hash) do nothing`,
        )
        .run(hash, estimate, now);
      const count = (
        tx.conn.prepare('select count(*) as n from section_token_cache').get() as { n: number }
      ).n;
      if (count > maxRows) {
        tx.conn
          .prepare(
            `delete from section_token_cache where hash in (
               select hash from section_token_cache order by created_at asc, hash asc limit ?)`,
          )
          .run(count - maxRows);
      }
    });
    return estimate;
  };

  const message = (messageId: string, text: string): number => {
    const row = cachedMessage.get(messageId) as { estimate: number } | undefined;
    if (row) return row.estimate;
    const estimate = o200kCount(text);
    db.write((tx) =>
      tx.conn
        .prepare(
          `insert into message_token_estimates (message_id, estimate, updated_at) values (?, ?, ?)
           on conflict (message_id) do update set
             estimate = excluded.estimate, updated_at = excluded.updated_at`,
        )
        .run(messageId, estimate, clock.now()),
    );
    return estimate;
  };

  return { section, message };
}

import type Database from 'better-sqlite3';
import * as z from 'zod';
import { isAuditEvent, parseEventPayload, type EventName } from '@koda/contracts/events';
import type { EventStore, JsonValue, WriteTx } from '../../db';
import { KodaError, type Logger } from '../../kernel';
import type { SecretRedactor } from '../ports';
import type { ResetRecord, Row } from './types';

/**
 * Reports of a reset (L03 §5.14 item 3): `row_mac.invalid` (audit) for every reset that caps,
 * plus `guardrails.integrity_failed` for L09's tables; an inserted row at or below its default is
 * logged at `debug` only. The resets listed for review (`guardrails.state.integrity.resets`) are
 * kept in `kernel_meta` until `guardrails.reviewIntegrity { reviewed: true }`.
 */

export const RESETS_META_KEY = 'guardrail.integrity.resets';
export const UNCONFIRMED_META_KEY = 'guardrail.anchorUnconfirmed';
/**
 * The state hash at the moment the anchor could not be read (R5840). While Koda has written no
 * anchor since, a later anchor that names this state was written before and so confirms it. The first
 * anchor written meanwhile rests on that unproved state and removes this mark.
 */
const UNCONFIRMED_STATE_KEY = 'guardrail.anchorUnconfirmedState';

export function markUnconfirmed(conn: Database.Database, hash: string, at: number) {
  writeMeta(conn, UNCONFIRMED_STATE_KEY, hash, at);
}
export const unconfirmedState = (conn: Database.Database) => readMeta(conn, UNCONFIRMED_STATE_KEY);

/** An anchor is about to be written over an unproved state: only a person can confirm it now. */
export function spoilUnconfirmed(conn: Database.Database, at: number) {
  writeMeta(conn, UNCONFIRMED_STATE_KEY, undefined, at);
}
export function clearUnconfirmed(conn: Database.Database, at: number) {
  writeMeta(conn, UNCONFIRMED_META_KEY, undefined, at);
  spoilUnconfirmed(conn, at);
}
const MAX_LISTED = 500;

/** L09's covered tables: their resets also emit `guardrails.integrity_failed`. */
const L09_TABLES: ReadonlySet<string> = new Set([
  'guardrail_rules',
  'egress_hosts',
  'budgets',
  'unsandboxed_targets',
  'guardrail_state',
  'settings',
]);

const ListedSchema = z
  .array(
    z.object({
      table: z.string().min(1).max(64),
      id: z.string().min(1).max(256),
      cause: z.string().max(64),
      found: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
    }),
  )
  .max(MAX_LISTED);
export type ListedReset = z.infer<typeof ListedSchema>[number];

const RowRefsSchema = z
  .array(z.object({ table: z.string().min(1).max(64), id: z.string().min(1).max(256) }))
  .max(MAX_LISTED);
export type RowRefs = z.infer<typeof RowRefsSchema>;

/** The found values as the event carries them: strings cut at 256, nulls left out. */
export function foundSummary(found: Row): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [column, value] of Object.entries(found)) {
    if (value === null) continue;
    out[column.slice(0, 64)] = typeof value === 'string' ? value.slice(0, 256) : value;
  }
  return out;
}

function rowRef(key: string): string {
  return (key === '' ? '-' : key).slice(0, 256);
}

function readMeta(conn: Database.Database, key: string): unknown {
  const raw = conn.prepare('select value from kernel_meta where key = ?').pluck().get(key);
  if (typeof raw !== 'string') return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

export function writeMeta(
  conn: Database.Database,
  key: string,
  value: JsonValue | undefined,
  at: number,
) {
  if (value === undefined) {
    conn.prepare('delete from kernel_meta where key = ?').run(key);
    return;
  }
  conn
    .prepare(
      `insert into kernel_meta (key, value, updated_at) values (?, ?, ?)
       on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at`,
    )
    .run(key, JSON.stringify(value), at);
}

export function listedResets(conn: Database.Database): ListedReset[] {
  const parsed = ListedSchema.safeParse(readMeta(conn, RESETS_META_KEY));
  return parsed.success ? parsed.data : [];
}

export function unconfirmedRows(conn: Database.Database): RowRefs | null {
  const raw = readMeta(conn, UNCONFIRMED_META_KEY);
  if (raw === undefined) return null;
  const parsed = RowRefsSchema.safeParse(raw);
  return parsed.success ? parsed.data : [];
}

export function createReporter(deps: {
  events: EventStore;
  redactor: SecretRedactor;
  logger: Logger;
}) {
  function emit(tx: WriteTx, name: EventName, payload: Record<string, unknown>) {
    const parsed = parseEventPayload(name, payload);
    if (!parsed.success)
      throw new KodaError('core.internal', { detail: `invalid ${name} payload` });
    deps.events.append(tx, {
      name,
      principal: 'system',
      payload: deps.redactor.redactValue(parsed.data as Record<string, JsonValue>),
      audit: isAuditEvent(name, 'system'),
    });
  }

  return {
    emit,
    /** Writes the events of `resets` and adds the capping ones to the review list. */
    report(tx: WriteTx, resets: readonly ResetRecord[], at: number) {
      const listed = listedResets(tx.conn);
      for (const r of resets) {
        if (!r.caps) {
          deps.logger.debug('covered row reset at its default', { table: r.table, cause: r.cause });
          continue;
        }
        const found = deps.redactor.redactValue(foundSummary(r.found));
        emit(tx, 'row_mac.invalid', {
          table: r.table,
          id: rowRef(r.key),
          cause: r.cause,
          action: r.action,
          found,
        });
        if (L09_TABLES.has(r.table)) {
          emit(tx, 'guardrails.integrity_failed', {
            table: r.table,
            rowRef: rowRef(r.key),
            cause: r.cause,
            action: r.action,
          });
        }
        listed.push({ table: r.table, id: rowRef(r.key), cause: r.cause, found });
      }
      writeMeta(tx.conn, RESETS_META_KEY, listed.slice(-MAX_LISTED) as JsonValue, at);
    },
  };
}

export type Reporter = ReturnType<typeof createReporter>;

import { AuditRowSchema, type AuditRow } from '@koda/contracts/entities/vault';
import type { Db } from '../db';
import { toIso, type Logger } from '../kernel';
import type { AuditLog } from './ports';

/**
 * `audit.list` (L03 §5.12): `events` rows with `audit = 1`, newest first, `from`/`to` inclusive,
 * paged by `seq`. Rows are data from disk: each is checked against `AuditRowSchema`, and one that
 * fails is skipped and logged rather than failing the page.
 */

export const AUDIT_PAGE_SIZE = 100;

interface Raw {
  seq: number;
  id: string;
  name: string;
  at: number;
  principal: string;
  entity_kind: string | null;
  entity_id: string | null;
  origin: string | null;
  payload: string;
}

export function createAuditLog(deps: { db: Db; logger: Logger }): AuditLog {
  const page = deps.db.conn.prepare(
    `select seq, id, name, at, principal, entity_kind, entity_id, origin, payload from events
      where audit = 1 and seq < @before and at >= @from and at <= @to
      order by seq desc limit @limit`,
  );
  return {
    list(input) {
      const before =
        input.cursor && /^\d{1,15}$/.test(input.cursor) ? Number(input.cursor) : Infinity;
      const raws = page.all({
        before: Number.isFinite(before) ? before : Number.MAX_SAFE_INTEGER,
        from: input.from ? Date.parse(input.from) : 0,
        to: input.to ? Date.parse(input.to) : Number.MAX_SAFE_INTEGER,
        limit: AUDIT_PAGE_SIZE + 1,
      }) as Raw[];
      const more = raws.length > AUDIT_PAGE_SIZE;
      const items: AuditRow[] = [];
      for (const raw of raws.slice(0, AUDIT_PAGE_SIZE)) {
        const parsed = AuditRowSchema.safeParse({
          id: raw.id,
          seq: raw.seq,
          name: raw.name,
          at: toIso(raw.at),
          principal: raw.principal,
          entityKind: raw.entity_kind,
          entityId: raw.entity_id,
          origin: raw.origin,
          payload: JSON.parse(raw.payload) as unknown,
        });
        if (parsed.success) items.push(parsed.data);
        else deps.logger.warn('audit row skipped', { seq: raw.seq });
      }
      const last = raws[AUDIT_PAGE_SIZE - 1];
      return { items, nextCursor: more && last ? String(last.seq) : null };
    },
  };
}

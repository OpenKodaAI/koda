import {
  ContextSnapshotSchema,
  CompactionSchema,
  type ContextSnapshot,
} from '@koda/contracts/entities/compaction';
import { KodaError, toIso } from '../../kernel';
import type { CompactionDeps } from './deps';
import { active, running, session, windowOf } from './session';
import { RangeInfo, readBytes } from './project';
import { compactionThreshold } from '../tokens/thresholds';

export const empty: ContextSnapshot = {
  usedTokens: null,
  source: 'unknown',
  canCompact: false,
  pendingCompaction: false,
  limitTokens: 0,
  bufferTokens: 0,
  categories: [],
  autoCompactAt: 'auto',
};
export function snapshot(d: CompactionDeps, id: string, pending: boolean) {
  const s = session(d, id);
  const usage = d.accounting.contextUsage(id);
  const row = d.db.conn
    .prepare('select source,dropped from context_snapshots where session_id=?')
    .get(id) as { source: string; dropped: string } | undefined;
  const last = d.db.conn
    .prepare(
      "select id,finished_at,tokens_before,tokens_after from compactions where status='applied' and session_id=? order by rowid desc limit 1",
    )
    .get(id) as
    | { id: string; finished_at: number; tokens_before: number; tokens_after: number | null }
    | undefined;
  const native = s.runtime === 'native';
  const { limitTokens, bufferTokens } = limitsOf(d, s, usage);
  const threshold = compactionThreshold(limitTokens, bufferTokens, s.setting);
  return ContextSnapshotSchema.parse({
    ...empty,
    ...usage,
    autoCompactAt: s.setting,
    limitTokens,
    bufferTokens,
    source: row?.source ?? 'unknown',
    usedTokens: s.used_tokens,
    ...(!native ? { managedBy: s.runtime } : {}),
    canCompact:
      s.origin !== 'import' &&
      (native ? s.setting !== 'off' : !!d.runtime?.supports(s.runtime, s.id)),
    pendingCompaction:
      pending ||
      (native &&
        threshold !== null &&
        s.used_tokens !== null &&
        s.used_tokens >= threshold &&
        !running(d, id)),
    ...(row && row.dropped !== '[]' ? { dropped: JSON.parse(row.dropped) } : {}),
    ...(last && last.tokens_after !== null
      ? {
          lastCompaction: {
            id: last.id,
            at: toIso(last.finished_at),
            freedTokens: Math.max(0, last.tokens_before - last.tokens_after),
          },
        }
      : {}),
  });
}
export function list(d: CompactionDeps, conversationId: string, cursor?: string) {
  active(d, conversationId);
  const offset = cursor && /^\d{1,9}$/.test(cursor) ? Number(cursor) : 0;
  const rows = d.db.conn
    .prepare(
      `select c.id,c.trigger,c.strategy,c.status,c.tokens_before tokensBefore,c.tokens_after tokensAfter,c.created_at from compactions c join sessions s on c.session_id=s.id where s.conversation_id=? order by c.rowid desc limit 51 offset ?`,
    )
    .all(conversationId, offset) as { created_at: number }[];
  return {
    items: rows.slice(0, 50).map((row) => {
      const { created_at, ...values } = row;
      return CompactionSchema.parse({ ...values, createdAt: toIso(created_at) });
    }),
    nextCursor: rows.length > 50 ? String(offset + 50) : null,
  };
}
export function summary(d: CompactionDeps, id: string) {
  const row = d.db.conn
    .prepare(
      "select c.* from compactions c join sessions s on s.id=c.session_id join conversations v on s.conversation_id=v.id where c.id=? and c.status='applied' and v.deleted_at is null",
    )
    .get(id) as
    { summary_blob: string | null; boundary_seq: number; reinjected: string } | undefined;
  if (!row?.summary_blob) throw new KodaError('context.no_summary');
  return {
    markdown: readBytes(d, row.summary_blob).toString('utf8'),
    coversFrom: RangeInfo.parse(JSON.parse(row.reinjected)).start,
    coversTo: row.boundary_seq,
  };
}

function limitsOf(
  d: CompactionDeps,
  s: ReturnType<typeof session>,
  usage: ReturnType<CompactionDeps['accounting']['contextUsage']>,
) {
  const native = s.runtime === 'native';
  const fallback =
    (native || !usage) && s.model_id && d.profiles.profileOf(s.model_id)
      ? windowOf(d, s)
      : undefined;
  const limitTokens = fallback?.limit ?? usage?.limitTokens ?? 0;
  const bufferTokens = fallback?.buffer ?? usage?.bufferTokens ?? 0;

  return { limitTokens, bufferTokens };
}

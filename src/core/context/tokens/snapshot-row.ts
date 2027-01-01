import * as z from 'zod';
import {
  ContextCategorySchema,
  ContextUsageSchema,
  DeferredContextSchema,
  type ContextCategoryId,
  type ContextUsageEntity,
} from '@koda/contracts/entities/context';
import type { AutoCompact } from '@koda/contracts/entities/conversation';
import type { Db, WriteTx } from '../../db';
import type { Clock } from '../../kernel';

/**
 * `context_snapshots` (L07 §2): the latest `ContextUsage` per session, read by `contextUsage` (L10
 * `agents.live`) and rewritten after every assembly (`estimate`) and every reported call
 * (`provider`). Rows are parsed on read; a row that does not parse reads as absent.
 */

export type AutoCompactSetting = 'auto' | 'off' | number;
export type SnapshotSource = 'provider' | 'estimate' | 'runtime' | 'unknown';

/** `inherit` resolves to the agent's `compact_policy` (L07 §5.4). */
export function resolveAutoCompact(
  conversation: AutoCompact,
  agentPolicy: 'auto' | 'off',
): AutoCompactSetting {
  return conversation === 'inherit' ? agentPolicy : conversation;
}

/** The column form: `auto`, `off` or `0.50`–`0.95` with two decimals (migration CHECK). */
export function autoCompactColumn(setting: AutoCompactSetting): string {
  return typeof setting === 'number' ? setting.toFixed(2) : setting;
}

function parseAutoCompact(column: string): AutoCompactSetting {
  if (column === 'auto' || column === 'off') return column;
  const value = Number(column);
  return Number.isFinite(value) ? value : 'auto';
}

export interface SnapshotWrite {
  sessionId: string;
  modelId: string;
  limitTokens: number;
  autoCompact: AutoCompactSetting;
  bufferTokens: number;
  categories: Readonly<Partial<Record<ContextCategoryId, number>>>;
  deferred: readonly z.infer<typeof DeferredContextSchema>[];
  source: SnapshotSource;
  dropped?: { count: number; tokens: number } | undefined;
  asOfSeq: number;
}

const CategoriesColumn = z.array(ContextCategorySchema);
const DeferredColumn = z.array(DeferredContextSchema);

interface Row {
  limit_tokens: number | null;
  auto_compact: string;
  buffer_tokens: number;
  categories: string;
  deferred: string;
}

export function categoriesList(
  values: Readonly<Partial<Record<ContextCategoryId, number>>>,
): { id: ContextCategoryId; tokens: number }[] {
  return (Object.entries(values) as [ContextCategoryId, number][])
    .filter(([, tokens]) => tokens > 0)
    .map(([id, tokens]) => ({ id, tokens }));
}

export function writeSnapshot(deps: { db: Db; clock: Clock }, row: SnapshotWrite): void {
  deps.db.write((tx) => writeSnapshotIn(tx, deps.clock, row));
}

export function writeSnapshotIn(tx: WriteTx, clock: Clock, row: SnapshotWrite) {
  const categories = categoriesList(row.categories);
  const used = categories.reduce((acc, c) => acc + c.tokens, 0);
  tx.conn
    .prepare(
      `insert into context_snapshots (session_id, model_id, limit_tokens, auto_compact,
           buffer_tokens, categories, deferred, dropped, used_tokens, source, as_of_seq, updated_at)
         values (@sessionId, @modelId, @limit, @autoCompact, @buffer, @categories, @deferred, @dropped,
           @used, @source, @asOfSeq, @now)
         on conflict (session_id) do update set
           model_id = excluded.model_id, limit_tokens = excluded.limit_tokens,
           auto_compact = excluded.auto_compact, buffer_tokens = excluded.buffer_tokens,
           categories = excluded.categories, deferred = excluded.deferred,
 dropped=case when excluded.source='provider' then context_snapshots.dropped else excluded.dropped end,
           used_tokens = excluded.used_tokens, source = excluded.source,
           as_of_seq = excluded.as_of_seq, updated_at = excluded.updated_at`,
    )
    .run({
      sessionId: row.sessionId,
      modelId: row.modelId,
      limit: row.limitTokens > 0 ? row.limitTokens : null,
      autoCompact: autoCompactColumn(row.autoCompact),
      buffer: row.bufferTokens,
      categories: JSON.stringify(categories),
      deferred: JSON.stringify(row.deferred),
      dropped: JSON.stringify(row.dropped?.count ? [{ id: 'memory', ...row.dropped }] : []),
      used: row.source === 'unknown' ? null : used,
      source: row.source,
      asOfSeq: row.asOfSeq,
      now: clock.now(),
    });
}

export function readSnapshot(db: Db, sessionId: string): ContextUsageEntity | null {
  const row = db.conn
    .prepare(
      `select limit_tokens, auto_compact, buffer_tokens, categories, deferred
       from context_snapshots where session_id = ?`,
    )
    .get(sessionId) as Row | undefined;
  if (!row || row.limit_tokens === null) return null;
  const categories = CategoriesColumn.safeParse(JSON.parse(row.categories));
  const deferred = DeferredColumn.safeParse(JSON.parse(row.deferred));
  const usage = ContextUsageSchema.safeParse({
    limitTokens: row.limit_tokens,
    autoCompactAt: parseAutoCompact(row.auto_compact),
    bufferTokens: row.buffer_tokens,
    categories: categories.success ? categories.data : [],
    ...(deferred.success && deferred.data.length > 0 ? { deferred: deferred.data } : {}),
  });
  return usage.success ? usage.data : null;
}

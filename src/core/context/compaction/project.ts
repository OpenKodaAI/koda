import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { KodaError } from '../../kernel';
import { wrapUntrusted } from '../../tools';
import { sha256Hex } from '../tokens/estimates';
import type { HistoryEntry, ProviderOptions } from '../ports';
import type { CompactionDeps } from './deps';
import { replacePruned, type Prune } from './layout';

export interface Boundary {
  id: string;
  session_id: string;
  boundary_seq: number | null;
  tail_from_seq: number | null;
  summary_blob: string | null;
  native_item_blob: string | null;
  native_provider: string | null;
  tainted: number;
  reinjected: string;
}
export const RangeInfo = z.object({
  from: z.string(),
  through: z.string(),
  start: z.number(),
  tail: z.string(),
  items: z.array(z.string()),
});
export function effective(
  d: CompactionDeps,
  id: string,
  seq = Number.MAX_SAFE_INTEGER,
  local = false,
) {
  let current: string | null = id,
    max = seq;
  const seen = new Set<string>();
  while (current && !seen.has(current)) {
    seen.add(current);
    const own = d.db.conn
      .prepare(
        `select * from compactions where session_id=? and status='applied' and
 (boundary_seq<=? or (strategy='native' and ?=0 and json_extract(reinjected,'$.end')<=?)) order by rowid desc limit 1`,
      )
      .get(current, max, Number(local), max) as Boundary | undefined;
    if (own) return own;
    const parent = d.db.conn
      .prepare("select parent_session_id,parent_seq from sessions where id=? and seed='inherit'")
      .get(current) as { parent_session_id: string; parent_seq: number } | undefined;
    if (!parent) break;
    current = parent.parent_session_id;
    max = parent.parent_seq;
  }
  return undefined;
}
export function readBytes(d: CompactionDeps, id: string) {
  const file = d.blobs.resolve(id);
  if (!file) throw new KodaError('context.no_summary');
  const bytes = readFileSync(file.path);
  if ('blb_' + sha256Hex(bytes) !== id) throw new KodaError('context.no_summary');
  return bytes;
}
export function visible(entries: readonly HistoryEntry[]) {
  return entries.filter(
    (e) => e.branch === 'current' && e.status !== 'deleted' && e.status !== 'superseded',
  );
}
export function pruneRows(d: Pick<CompactionDeps, 'db'>, id: string) {
  return d.db.conn
    .prepare('select kind,ref_id ref,tokens_freed tokens from context_prunes where session_id=?')
    .all(id) as Prune[];
}
export function projection(
  d: CompactionDeps,
  id: string,
  all: readonly HistoryEntry[],
  modelId: string,
  local = false,
) {
  let row = effective(d, id, undefined, local);
  let providerOptions: ProviderOptions | undefined;
  if (row?.native_item_blob) {
    const p = d.profiles.profileOf(modelId);
    if (row.native_provider === modelId && d.native && (p?.nativeCompaction || p?.contextEditing))
      providerOptions = d.native.apply(modelId, readBytes(d, row.native_item_blob));
    else row = effective(d, id, undefined, true);
  }
  const rows = visible(all);
  const info = row ? RangeInfo.parse(JSON.parse(row.reinjected)) : undefined;
  const through = info ? rows.findLastIndex((e) => e.messageId === info.through) : -1;
  const prunes = pruneRows(d, id);
  const tail = rows.slice(through + 1);
  const entries = prunes.length ? replacePruned(tail, prunes) : tail;
  const previous = row?.summary_blob ? readBytes(d, row.summary_blob).toString('utf8') : '';
  const tainted =
    !!row?.tainted || (!!row && row.session_id !== id && d.taint.state(id) === 'tainted');
  const preamble = row && info ? summaryPreamble(id, row.id, tainted, previous, info) : null;
  return { entries, previous, preamble, providerOptions, tainted, info };
}

export function summaryPreamble(
  id: string,
  jobId: string,
  tainted: boolean,
  previous: string,
  info: { from: string; through: string; items: string[] },
) {
  let preamble: string | null = null;
  const text = [previous, ...info.items]
    .filter(Boolean)
    .join('\n\n')
    .replace(/<(\s*\/?\s*conversation_summary)/gi, '&lt;$1');
  const body = tainted
    ? wrapUntrusted(text, {
        id: sha256Hex(jobId).slice(0, 16),
        source: 'session:' + id,
        origin: null,
      })
    : text;
  if (body)
    preamble =
      '<conversation_summary from="' +
      info.from +
      '" to="' +
      info.through +
      '">\n' +
      body +
      '\n</conversation_summary>';
  return preamble;
}

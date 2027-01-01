import { idSchema } from '@koda/contracts/schemas/ids';
import { ContextSectionSchema, type ContextSection } from '@koda/contracts/entities/compaction';
import { createKernelMeta, publishEvent, type WriteTx } from '../../db';
import type { CompactionDeps } from './deps';
import { session } from './session';
import { writeSnapshot } from '../tokens/snapshot-row';

interface Reading {
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}
export interface RuntimeReport {
  sessionId: string;
  modelId: string;
  limit: number;
  systemTokens: number;
  usage: Reading | null;
}
const key = (id: string) => 'context.sections.' + id;
export function inspection(d: CompactionDeps) {
  const meta = createKernelMeta(d);
  function updated(id: string, sections?: ContextSection[]) {
    const s = session(d, id),
      usage = d.accounting.contextUsage(id);
    d.db.write((tx) => {
      if (sections) meta.set(tx, key(id), sections);
      const ratio =
        usage?.limitTokens && s.used_tokens ? Math.min(1, s.used_tokens / usage.limitTokens) : 0;
      if (ratio >= 0.95 && !meta.get('context.warned.' + id)) {
        publishEvent(d, tx, 'context.near_limit', 'system', {
          sessionId: idSchema('ses').parse(id),
          conversationId: idSchema('cnv').parse(s.conversation_id),
          ratio,
        });
        meta.set(tx, 'context.warned.' + id, true);
      }
      d.engine.ctx.touch(tx, s.conversation_id);
    });
  }
  function runtime(report: RuntimeReport) {
    const { sessionId, modelId, limit, systemTokens, usage } = report;
    const s = session(d, sessionId);
    const total = usage ? usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens : 0;
    const system = Math.min(systemTokens, total);
    writeSnapshot(d, {
      sessionId,
      modelId,
      limitTokens: limit,
      bufferTokens: 0,
      autoCompact: s.setting,
      categories: usage ? { system, messages: total - system } : {},
      deferred: [],
      source: usage ? 'runtime' : 'unknown',
      asOfSeq: s.last_seq,
    });
    updated(sessionId, []);
  }
  function purge(tx: WriteTx, conversationId: string, only: string | null = null) {
    tx.conn
      .prepare(
        `delete from kernel_meta where key in (select k.prefix || s.id from sessions s
           join (select 'context.sections.' as prefix union all select 'context.warned.') k
          where s.conversation_id = ? and (? is null or s.id = ?))`,
      )
      .run(conversationId, only, only);
  }
  const read = (id: string) => ContextSectionSchema.array().safeParse(meta.get(key(id))).data ?? [];
  return { read, updated, runtime, purge };
}

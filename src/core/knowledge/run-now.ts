import type { KnowledgeDeps } from './ports';
import { invalidate, type Item } from './records';
import { enqueue } from './states';

/**
 * "Sync now" for knowledge sources (L22 §5.6, R4413). An upload has no source to read again and
 * is retried from its item. A paused item waits for an answer about its cost.
 */
export function runNow(d: KnowledgeDeps) {
  return (ids?: readonly string[]): { started: number } =>
    d.db.write((tx) => {
      const items = tx.conn
        .prepare(
          `select i.* from knowledge_items i join sync_jobs s on s.id = 'knowledge:' || i.id
            where s.kind = 'knowledge' and i.origin <> 'upload'
              and i.status in ('indexed', 'failed', 'queued', 'indexing', 'syncing')
              and (i.source_brand is null or i.source_account_id is not null)
              and (@ids is null or s.id in (select value from json_each(@ids)))`,
        )
        .all({ ids: ids ? JSON.stringify(ids) : null }) as Item[];
      for (const item of items) {
        if (item.status !== 'indexed' && item.status !== 'failed') continue;
        enqueue(d, tx, item);
        invalidate(d, tx, item.agent_id);
      }
      return { started: items.length };
    });
}

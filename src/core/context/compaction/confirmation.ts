import { categoriesList, writeSnapshotIn } from '../tokens/snapshot-row';
import type { CompactionDeps, RuntimeCounts } from './deps';
import { begin, record, type Job } from './persist';

/** The contract for a numeric card requires a real baseline. An acknowledgement alone has no savings. */
export function runtimeConfirmed(d: CompactionDeps, j: Job, report: RuntimeCounts) {
  const s = j.session;
  const before = report.beforeTokens ?? s.used_tokens;
  const after = report.afterTokens;
  d.db.write((tx) => {
    if (!tx.conn.prepare('select 1 from context_snapshots where session_id=?').get(s.id)) {
      writeSnapshotIn(tx, d.clock, {
        sessionId: s.id,
        modelId: s.model_id,
        autoCompact: s.setting,
        limitTokens: 0,
        bufferTokens: 0,
        categories: {},
        deferred: [],
        source: 'unknown',
        asOfSeq: s.last_seq,
      });
    }
    if (before !== null) {
      const measured = { ...j, before };
      if (j.trigger === 'auto' || s.used_tokens === null) begin(d, tx, measured);
      if (after !== undefined) {
        record(d, tx, measured, { strategy: 'runtime', after, tainted: false, prunes: [] });
        return;
      }
      tx.conn
        .prepare(
          `update compactions set strategy='runtime',tokens_before=?,tokens_after=null,
       status='applied',finished_at=? where id=? and status='running'`,
        )
        .run(before, d.clock.now(), j.id);
    }
    // A prior context total no longer describes the compacted thread.
    tx.conn
      .prepare(
        'update context_snapshots set used_tokens=?,source=?,categories=?,updated_at=? where session_id=?',
      )
      .run(
        after ?? null,
        after === undefined ? 'unknown' : 'runtime',
        JSON.stringify(after === undefined ? [] : categoriesList({ messages: after })),
        d.clock.now(),
        s.id,
      );
    d.engine.ctx.compactionNotice(tx, s.id, s.conversation_id, null, 'runtime');
    d.engine.ctx.touch(tx, s.conversation_id);
  });
}

import { publishEvent, type WriteTx } from '../db';
import { KodaError } from '../kernel';
import type { JobHandler } from '../storage';
import { lookup, invalidate, accountUpload, type Item } from './records';
import { clearCheckpoints, Pause, type Runtime, interrupted, requireSettledMedia } from './media';
import { plan } from './plan';
import { write, clean, removeBatch, copyVectors } from './write';
import { enqueue, progress, payload, detach, dropUploadJobs, success, fail } from './states';
import { approvedEmbedding, clearConsent, recoverDecisions, jobMode } from './consent';
import { isForge } from './connectors';
import { fetcher, digest } from './fetch';

export function jobs(d: Runtime) {
  const fetch = fetcher(d),
    running = new Map<string, AbortController>();
  const handle: JobHandler = async (job, ctx) => {
    const id = String(job.payload.itemId),
      i = lookup(d, id);
    if (!i || !['queued', 'indexing', 'syncing'].includes(i.status)) return;
    const controller = new AbortController(),
      signal = controller.signal;
    running.set(id, controller);
    const task = { d, i, signal, warnings: new Set<string>() };
    const update = progress(d, i, ctx);
    try {
      update('fetching', 0);
      await clean(d, i);
      signal.throwIfAborted();
      requireSettledMedia(d, i.id);
      await d.quota.ensureMeasured(i.agent_id);
      signal.throwIfAborted();
      const force = jobMode(job.payload);
      const source = await fetch(
        force ? { ...i, etag: null, last_modified: null, sync_cursor: null } : i,
        signal,
      );
      signal.throwIfAborted();
      if (source.unchanged) return d.db.write((tx) => success(task, tx, source));
      update('converting', 20);
      const changes = await plan(task, source, force);
      signal.throwIfAborted();
      update('chunking', 40);
      const chunks = changes.changed.flatMap((doc) => doc.chunks);
      const size = chunks.reduce((sum, c) => sum + Buffer.byteLength(c.text), 0);
      if (size) d.quota.assertQuota(i.agent_id, size);
      update('embedding', 50);
      if (chunks.length) {
        const ready = await d.embeddings
          .prepareChunks(
            chunks,
            {
              revision: digest(
                JSON.stringify([i.id, changes.changed.map((doc) => [doc.externalId, doc.hash])]),
              ),
              approved: (estimateId) => approvedEmbedding(d, i.id, estimateId),
            },
            signal,
          )
          .catch((error) => {
            if (error instanceof KodaError && error.code.startsWith('embedding.')) return undefined;
            throw error;
          });
        if (ready?.paused) throw new Pause(ready.paused, undefined, ready.remainder);
      }
      signal.throwIfAborted();
      await write(task, changes, (tx) => success(task, tx, source, changes));
    } catch (error) {
      if (signal.aborted) return;
      await clean(d, i);
      if (controller.signal.aborted) return;
      const reason =
        error instanceof Pause || error instanceof KodaError
          ? error
          : new KodaError('knowledge.index_failed');
      if (reason instanceof KodaError && reason.retryable && job.attempts + 1 < job.maxAttempts)
        throw reason;
      d.db.write((tx) => fail(d, tx, i, reason));
      if (reason instanceof KodaError) throw reason;
    } finally {
      running.delete(id);
    }
  };
  d.runner.register('knowledge.vectors', async (job) => {
    const item = lookup(d, String(job.payload.itemId));
    if (item && item.status !== 'deleting') await copyVectors(d, item);
  });
  const ready = () => !d.embeddings.chunksHeld();
  d.runner.register('knowledge.ingest', handle, ready);
  d.runner.register('knowledge.sync', handle, ready);
  function forget(tx: WriteTx, i: Item) {
    clearCheckpoints(d, i.id);
    clearConsent(tx.conn, i.id);
    tx.conn.prepare('DELETE FROM knowledge_items WHERE id=?').run(i.id);
    if (i.blob_id) {
      d.blobs.removeRef(tx, i.blob_id, { kind: 'knowledge_item', id: i.id });
      accountUpload(d, tx, i.agent_id, i.blob_id, -(i.size_bytes ?? 0));
    }
    invalidate(d, tx, i.agent_id);
    publishEvent(d, tx, 'knowledge.removed', 'system', payload(i));
  }
  d.runner.register('knowledge.delete', async (job) => {
    const i = lookup(d, String(job.payload.itemId));
    if (job.payload.repo)
      await d.git.remove(String(job.payload.agentId), String(job.payload.itemId));
    if (i?.status !== 'deleting') return;
    await clean(d, i, true);
    if (lookup(d, i.id)) d.db.write((tx) => forget(tx, i));
  });
  function cancel(tx: WriteTx, i: Item) {
    detach(d, tx, i);
    tx.afterCommit(() => running.get(i.id)?.abort());
  }
  function remove(tx: WriteTx, i: Item, cascade = false) {
    cancel(tx, i);
    const repo = i.origin === 'git' || isForge(i.source_brand);
    if (!cascade || repo) {
      d.jobs.enqueue(
        {
          kind: 'knowledge.delete',
          dedupKey: 'knowledge.delete:' + i.id,
          maxAttempts: 5,
          payload: { ...payload(i), repo },
        },
        tx,
      );
      tx.afterCommit(() => d.runner.poke());
    }
    if (cascade) {
      while (removeBatch(d, tx, i, true)) {
        /* Agent deletion shares the owner's transaction. */
      }
      forget(tx, i);
    } else
      tx.conn
        .prepare("UPDATE knowledge_items SET status='deleting',next_sync_at=NULL WHERE id=?")
        .run(i.id);
  }
  function account(id: string, reason: 'expired' | 'removed') {
    d.db.whenIdle(() =>
      d.db.write((tx) => {
        const rows = tx.conn
          .prepare("SELECT * FROM knowledge_items WHERE source_account_id=? AND status!='deleting'")
          .all(id) as Item[];
        for (const i of rows) {
          cancel(tx, i);
          if (reason === 'expired') {
            if (i.error_code !== 'integrations.account_expired')
              fail(d, tx, i, new KodaError('integrations.account_expired'));
          } else
            tx.conn
              .prepare(
                `UPDATE knowledge_items SET status=CASE WHEN last_synced_at IS NULL THEN 'failed' ELSE 'indexed' END,source_account_id=null,stage=null,paused_reason=null,error_code=null,next_sync_at=null WHERE id=?`,
              )
              .run(i.id);
        }
      }),
    );
  }
  function recoverJobs() {
    // The last permitted lease can become dead on boot. It must remain actionable too.
    const items = d.db.conn
      .prepare(
        `SELECT i.*,m.key IS NOT NULL AS unresolved FROM knowledge_items i
      LEFT JOIN kernel_meta m ON m.key='knowledge-media:'||i.id||':pending'
      WHERE i.status IN ('queued','indexing','syncing')
      AND (m.key IS NOT NULL OR NOT EXISTS (
        SELECT 1 FROM jobs j WHERE j.dedup_key='knowledge:'||i.id
        AND j.status IN ('queued','leased')
      ))`,
      )
      .all() as (Item & { unresolved: number })[];
    for (const i of items)
      d.db.write((tx) => {
        detach(d, tx, i);
        fail(d, tx, i, i.unresolved ? interrupted() : new KodaError('knowledge.index_failed'));
      });
  }
  let stop: (() => void) | undefined;
  let off: (() => void) | undefined;
  function tick() {
    stop = d.clock.setTimer(60000, tick);
    const now = d.clock.now();
    d.db.write((tx) => {
      const rows = tx.conn
        .prepare(
          "SELECT * FROM knowledge_items WHERE status='indexed' AND next_sync_at<=? ORDER BY next_sync_at LIMIT 4",
        )
        .all(now) as Item[];
      for (const i of rows) {
        enqueue(d, tx, i);
        invalidate(d, tx, i.agent_id);
      }
    });
  }
  async function fresh(agentId: string) {
    const now = d.clock.now();
    const rows = d.db.conn
      .prepare(
        "SELECT * FROM knowledge_items WHERE agent_id=? AND origin='local-folder' AND status='indexed' AND last_synced_at<=?",
      )
      .all(agentId, now - 3600000) as Item[];
    for (const i of rows) {
      const docs = d.db.conn
        .prepare('SELECT id,external_id,content_hash,tainted FROM knowledge_docs WHERE item_id=?')
        .all(i.id) as { id: number; external_id: string; content_hash: string; tainted: number }[];
      const byPath = new Map(docs.map((row) => [row.external_id, row]));
      const source = await fetch(i, new AbortController().signal);
      const marks = new Map<number, boolean>();
      for await (const f of source.files) {
        const doc = byPath.get(f.externalId);
        if (!doc || !f.path) continue;
        const mark = d.taint.fileMarked(f.path, null, doc.content_hash);
        if (!!doc.tainted !== mark) marks.set(doc.id, mark);
      }
      d.db.write((tx) => {
        if (lookup(d, i.id)?.status !== 'indexed') return;
        for (const [id, m] of marks)
          tx.conn.prepare('UPDATE knowledge_docs SET tainted=? WHERE id=?').run(Number(m), id);
        enqueue(d, tx, i);
        invalidate(d, tx, i.agent_id);
      });
    }
  }
  return {
    remove,
    fresh,
    deleteForAgent(tx: WriteTx, agentId: string) {
      for (const i of tx.conn
        .prepare('SELECT * FROM knowledge_items WHERE agent_id=?')
        .all(agentId) as Item[])
        remove(tx, i, true);
    },
    start() {
      if (stop) return;
      recoverJobs();
      dropUploadJobs(d);
      recoverDecisions(d);
      off = d.accountChange?.(account);
      stop = d.clock.setTimer(120000, tick);
    },
    async close() {
      off?.();
      stop?.();
      stop = undefined;
      for (const active of running.values()) active.abort();
      await d.worker.close();
    },
  };
}

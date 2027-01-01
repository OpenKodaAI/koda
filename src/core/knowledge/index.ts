import { mediaReadingPatch } from '@koda/contracts/context-data-meta';
import { KodaError } from '../kernel';
import type { WriteTx } from '../db';
import { reader } from './reader';
import { copyOf, forHosts, offers } from './copy';
import { createIngestWorker } from './worker';
import { additions } from './create';
import { reading } from './admission';
import { queries, invalidate, local, view, requireItem, type Item, type Service } from './records';
import { acceptQuote, type ReadingMode } from './consent';
import { enqueue } from './states';
import { releaseAttempt, interruptedMedia } from './media';
import { jobs } from './jobs';
import { runNow } from './run-now';
import type { KnowledgeDeps, KnowledgeModule } from './ports';
export type { KnowledgeQuery } from './ports';
export type * from './ports';
export { openCopy, type HostKnowledge, type KnowledgeCopy, type KnowledgeOffer } from './copy';
export { createIngestWorker } from './worker';
export { clearMediaCheckpoints } from './detached';

function readingChange(i: Item, o: ReturnType<typeof reading>): ReadingMode {
  const patch = mediaReadingPatch(
    {
      readImages: i.read_images,
      ocrModelId: i.ocr_model_id ?? undefined,
      transcribeMedia: !!i.transcribe_media,
    },
    { readImages: o.mode, ocrModelId: o.model ?? undefined, transcribeMedia: o.transcribe },
  );
  if (!patch) return false;
  if (!patch.readImages) return 'audio';
  return patch.transcribeMedia === undefined ? 'images' : 'media';
}
export function createKnowledge(deps: KnowledgeDeps) {
  const d = { ...deps, worker: deps.worker ?? createIngestWorker(deps.clock) };
  const lifecycle = jobs(d),
    { commands, prepare, importFile, importLink, copyItems } = additions(d);
  function update(id: string, apply: (tx: WriteTx, i: Item) => void) {
    return d.db.write((tx) => {
      const i = requireItem(d, id);
      apply(tx, i);
      return { value: view(d, requireItem(d, id)), changeSeq: invalidate(d, tx, i.agent_id) };
    });
  }
  const service: Service = {
    ...queries(d),
    ...commands,
    async updateSelection({ id, selection }) {
      return update(id, (tx, i) => {
        if (i.origin !== 'connector' || !i.source_account_id)
          throw new KodaError('integrations.not_connected');
        tx.conn
          .prepare('UPDATE knowledge_items SET source_selection=?,sync_cursor=null WHERE id=?')
          .run(JSON.stringify(selection), id);
        enqueue(d, tx, i);
      });
    },
    async retry({ id }) {
      return update(id, (tx, i) => {
        if (i.status !== 'failed') throw new KodaError('knowledge.not_failed');
        enqueue(d, tx, i);
      });
    },
    async resume({ id, estimateId }, caller) {
      local(caller);
      const held = d.embeddings.chunksHeld();
      return update(id, (tx, i) => {
        if (i.status !== 'paused') throw new KodaError('knowledge.not_paused');
        acceptQuote(d, tx, id, estimateId, held);
        const retry = i.warning_codes === JSON.stringify([interruptedMedia]);
        // A retry of interrupted media must not approve a fresh scan or embedding estimate.
        if (retry) releaseAttempt(tx, id);
        enqueue(d, tx, i, 'resume');
      });
    },
    async syncNow({ id }) {
      return update(id, (tx, i) => {
        if (i.status !== 'indexed') throw new KodaError('knowledge.busy');
        if (i.source_brand && !i.source_account_id)
          throw new KodaError('integrations.not_connected');
        enqueue(d, tx, i);
      });
    },
    async remove({ ids }) {
      return d.db.write((tx) => {
        const rows = [...new Set(ids)].map((id) => requireItem(d, id));
        for (const i of rows) lifecycle.remove(tx, i);
        return { value: { ok: true as const }, changeSeq: invalidate(d, tx, rows[0]!.agent_id) };
      });
    },
    async setHostCopy({ id, enabled }, caller) {
      local(caller);
      return update(id, (tx) => {
        tx.conn
          .prepare('UPDATE knowledge_items SET host_copy=?,updated_at=? WHERE id=?')
          .run(Number(enabled), d.clock.now(), id);
      });
    },
    async setUntrusted({ id, untrusted }, caller) {
      if (!untrusted) local(caller);
      return update(id, (tx) => {
        tx.conn
          .prepare('UPDATE knowledge_items SET force_taint=?,updated_at=? WHERE id=?')
          .run(Number(untrusted), d.clock.now(), id);
      });
    },
    async setMediaReading(input, caller) {
      const item = requireItem(d, input.id);
      const o = reading(d, item.agent_id, input, caller, item);
      const mode = input.reread || readingChange(item, o);
      if (!mode) return { value: view(d, item), changeSeq: d.feed.head() };
      return update(input.id, (tx, i) => {
        tx.conn
          .prepare(
            'UPDATE knowledge_items SET read_images=?,ocr_model_id=?,transcribe_media=? WHERE id=?',
          )
          .run(o.mode, o.model, Number(o.transcribe), i.id);
        enqueue(d, tx, i, mode);
      });
    },
    acceptOcrDownload: d.embeddings.acceptOcrDownload,
  };
  const module = {
    service,
    prepare,
    importFile,
    importLink,
    copyItems,
    deleteForAgent: lifecycle.deleteForAgent,
    sync: { kind: 'knowledge' as const, runNow: runNow(d) },
    start: lifecycle.start,
    close: lifecycle.close,
    /** What a host with an automation of the agent gets when the person asked for it (§5.10). */
    onHosts: forHosts.bind(null, d.db),
    offers: offers.bind(null, d.db),
    copyOf: copyOf.bind(null, d.db),
    ...reader(d, lifecycle.fresh),
  };
  return module satisfies KnowledgeModule;
}

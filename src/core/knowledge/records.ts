import { isAbsolute, join, posix } from 'node:path';
import { quote } from './consent';
import * as z from 'zod';
import { toIso, KodaError } from '../kernel';
import { keyText } from '@koda/contracts/text';
import {
  KnowledgeDocumentSchema,
  KnowledgeItemSchema,
  KnowledgeSelectionSchema,
  type KnowledgeItem,
  type KnowledgeBrand,
} from '@koda/contracts/entities/knowledge';
import { scopedTopic, toStoredTopic } from '@koda/contracts/topics';
import type { Id } from '@koda/contracts/ids';
import { idSchema } from '@koda/contracts/schemas/id-schema';
import type { WriteTx } from '../db';
import type { ContextService, ContextCaller } from '@koda/contracts/rpc/context-service';
import type { KnowledgeDeps } from './ports';
export type Service = ContextService<'knowledge'>;
interface StoredDoc {
  externalId: string;
  contentHash: string;
  tainted: number;
}
export type Item = {
  id: Id<'kno'>;
  agent_id: Id<'agt'>;
  name: string;
  location: string;
  kind: KnowledgeItem['kind'];
  origin: KnowledgeItem['origin'];
  source_brand: KnowledgeBrand | null;
  source_account_id: string | null;
  source_selection: string | null;
  status: 'queued' | 'indexed' | 'indexing' | 'failed' | 'paused' | 'deleting' | 'syncing';
  stage: KnowledgeItem['stage'] | null;
  blob_id: string | null;
  size_bytes: number | null;
  doc_count: number;
  progress: number | null;
  error_code: string | null;
  warning_codes: string | null;
  skipped_count: number;
  force_taint: number;
  paused_reason: 'confirm' | 'budget' | null;
  estimated_tokens: number | null;
  estimated_cost_micro: number | null;
  read_images: KnowledgeItem['readImages'];
  ocr_model_id: string | null;
  transcribe_media: number;
  host_copy: number;
  etag: string | null;
  last_modified: string | null;
  sync_cursor: string | null;
  last_synced_at: number | null;
  next_sync_at: number | null;
  added_at: number;
  updated_at: number;
};
export function local(caller: ContextCaller) {
  if (caller.principal !== 'local-desktop') throw new KodaError('rpc.forbidden');
}
export function agent(d: KnowledgeDeps, id: string) {
  if (!d.db.conn.prepare('SELECT id FROM agents WHERE id=?').get(id))
    throw new KodaError('agent.not_found');
}
// Pending deletion still owns the bytes. Prefer a live item when both are present.
export function uploadOwner(tx: WriteTx, agentId: string, blobId: string) {
  return tx.conn
    .prepare<[string, string], Pick<Item, 'id' | 'status'>>(
      "SELECT id,status FROM knowledge_items WHERE agent_id=? AND origin='upload' AND blob_id=? ORDER BY status='deleting' LIMIT 1",
    )
    .get(agentId, blobId);
}
// Call before insertion or after deletion to count other references in the same write.
export function accountUpload(
  d: KnowledgeDeps,
  tx: WriteTx,
  agentId: string,
  blobId: string | null | undefined,
  delta: number | null | undefined,
) {
  if (blobId && delta && !uploadOwner(tx, agentId, blobId))
    d.quota.applyDelta(tx, agentId, { knowledge: delta });
}
export function lookup(d: KnowledgeDeps, id: string) {
  return d.db.conn.prepare('SELECT * FROM knowledge_items WHERE id=?').get(id) as Item | undefined;
}
export function requireItem(d: KnowledgeDeps, id: string) {
  const item = lookup(d, id);
  if (!item || item.status === 'deleting') throw new KodaError('knowledge.not_found');
  return item;
}
export function invalidate(d: KnowledgeDeps, tx: WriteTx, agentId: string) {
  return d.feed.append(tx, [
    { ...toStoredTopic(scopedTopic('knowledge', agentId)), op: 'invalidate' },
  ]);
}
export function selection(i: Item) {
  return KnowledgeSelectionSchema.parse(JSON.parse(i.source_selection ?? '[]'));
}
export function view(d: KnowledgeDeps, r: Item) {
  const warnings = z
    .array(z.string())
    .parse(JSON.parse(r.warning_codes ?? '[]'))
    .map((code) => keyText(code));
  const taintedFiles = Number(
    d.db.conn
      .prepare(
        "SELECT count(*) FROM knowledge_docs WHERE item_id=? AND tainted=1 AND status='indexed'",
      )
      .pluck()
      .get(r.id),
  );
  return KnowledgeItemSchema.parse({
    id: r.id,
    agentId: r.agent_id,
    name: r.name,
    kind: r.kind,
    location: r.location,
    origin: r.origin,
    sizeBytes: r.size_bytes ?? undefined,
    status:
      r.status === 'failed'
        ? 'failed'
        : ['indexed', 'syncing'].includes(r.status)
          ? 'indexed'
          : 'indexing',
    syncing: r.status === 'syncing',
    progress: r.progress ?? undefined,
    stage: r.stage ?? undefined,
    addedAt: toIso(r.added_at),
    ...(r.source_brand
      ? { source: { brand: r.source_brand, itemCount: r.doc_count, sync: 'daily' } }
      : {}),
    ...(r.source_brand && !r.source_account_id ? { needs: 'connect' } : {}),
    warnings,
    skippedCount: r.skipped_count,
    ...(r.last_synced_at !== null ? { lastSyncedAt: toIso(r.last_synced_at) } : {}),
    untrusted: !!r.force_taint || ['connector', 'url', 'git'].includes(r.origin),
    ...(r.paused_reason
      ? {
          paused: {
            ...quote(d, r.id),
            reason: r.paused_reason,
            tokens: r.estimated_tokens ?? 0,
            costMicro: r.estimated_cost_micro,
          },
        }
      : {}),
    readImages: r.read_images,
    ocrModelId: r.ocr_model_id ?? undefined,
    transcribeMedia: !!r.transcribe_media,
    hostCopy: !!r.host_copy,
    taintedFiles,
    ...(r.error_code ? { error: keyText(r.error_code) } : {}),
  });
}
export function queries(d: KnowledgeDeps): Pick<Service, 'list' | 'get' | 'docs' | 'chunk'> {
  const conn = d.db.conn;
  /** The marked file behind a document: its own, or the archive that it came out of (§5.2 step 5). */
  function markedPath(item: Item, doc: StoredDoc) {
    if (!doc.tainted || !['local-folder', 'git'].includes(item.origin)) return;
    if (!isAbsolute(item.location)) return;
    const own = join(item.location, doc.externalId);
    if (d.taint.fileMarked(own, null, doc.contentHash)) return own;
    for (let at = posix.dirname(doc.externalId); at !== '.' && at !== '/'; at = posix.dirname(at)) {
      const archive = join(item.location, at);
      if (d.taint.hasFileMark(archive, null)) return archive;
    }
    return;
  }
  function page(item: Item, { cursor = '0', limit = 200, tainted = false, local = false } = {}) {
    if (!/^\d{1,8}$/.test(cursor)) throw new KodaError('rpc.invalid_input');
    const rows = conn
      .prepare(
        `SELECT title,external_id externalId,status,skip_reason skipReason,size_bytes sizeBytes,tainted,content_hash contentHash FROM knowledge_docs
 WHERE item_id=? AND substr(external_id,1,1)!=char(1) AND skip_reason IS NOT 'staging'${tainted ? " AND tainted=1 AND status='indexed'" : ''} ORDER BY id LIMIT ? OFFSET ?`,
      )
      .all(item.id, limit + 1, Number(cursor)) as StoredDoc[];
    return {
      items: rows.slice(0, limit).map((row) => {
        const { contentHash: _hash, ...doc } = row;
        const path = local ? markedPath(item, row) : undefined;
        return KnowledgeDocumentSchema.parse({
          ...doc,
          tainted: !!doc.tainted,
          ...(path === undefined ? {} : { markedPath: path }),
        });
      }),
      nextCursor: rows.length > limit ? String(Number(cursor) + limit) : null,
    };
  }
  return {
    list({ agentId }) {
      agent(d, agentId);
      const rows = conn
        .prepare(
          "SELECT * FROM knowledge_items WHERE agent_id=? AND status!='deleting' ORDER BY added_at,id",
        )
        .all(agentId) as Item[];
      return rows.map((r) => view(d, r));
    },
    get({ id }) {
      const r = requireItem(d, id),
        item = view(d, r);
      return {
        ...item,
        docs: page(r),
        warnings: item.warnings ?? [],
        skipped: r.skipped_count,
        nextSyncAt: r.next_sync_at === null ? null : toIso(r.next_sync_at),
        ...(r.origin === 'connector' && r.source_selection !== null
          ? { selection: selection(r) }
          : {}),
        ...(r.source_account_id === null
          ? {}
          : { accountId: idSchema('acc').parse(r.source_account_id) }),
      };
    },
    docs({ id, cursor, limit, tainted }, { principal }) {
      return page(requireItem(d, id), {
        limit,
        ...(cursor === undefined ? {} : { cursor }),
        tainted: tainted === true,
        // A phone learns no path of this computer, and could not clear the mark (L09 §5.15).
        local: principal === 'local-desktop',
      });
    },
    chunk({ itemId, chunk }) {
      requireItem(d, itemId);
      const row = conn
        .prepare(
          `SELECT d.title,d.url,c.text,c.heading_path FROM knowledge_chunks c JOIN knowledge_docs d ON d.id=c.doc_id
 WHERE d.status='indexed' AND c.item_id=? AND c.id=?`,
        )
        .get(itemId, chunk) as
        { title: string; url: string | null; text: string; heading_path: string } | undefined;
      if (!row) throw new KodaError('knowledge.not_found');
      return {
        title: row.title,
        text: row.text,
        headingPath: row.heading_path.split(' › '),
        ...(row.url ? { url: row.url } : {}),
      };
    },
  };
}

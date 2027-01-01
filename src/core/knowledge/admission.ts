import * as z from 'zod';
import { KnowledgeMediaOptions } from '@koda/contracts/entities/knowledge';
import { requestedPaidReaders } from '@koda/contracts/context-data-meta';
import type { ContextCaller } from '@koda/contracts/rpc/context-service';
import { publishEvent, type WriteTx } from '../db';
import { KodaError } from '../kernel';
import { forced, rememberMode } from './consent';
import { address } from './fetch';
import {
  accountUpload,
  agent,
  local,
  invalidate,
  uploadOwner,
  requireItem,
  type Item,
} from './records';
import { copyCheckpoints, interrupted } from './media';
import { enqueue, payload, fail } from './states';
import { copyRows } from './write';
import type { KnowledgeDeps } from './ports';

const options = z.object({ ...KnowledgeMediaOptions, reread: z.literal(true).optional() });
function effective(o: z.infer<typeof options>, prior?: Item) {
  const mode = o.readImages ?? prior?.read_images ?? 'off';
  return {
    mode,
    model: mode === 'model' ? (o.ocrModelId ?? prior?.ocr_model_id ?? null) : null,
    transcribe: o.transcribeMedia ?? !!prior?.transcribe_media,
  };
}
export function reading(
  d: KnowledgeDeps,
  agentId: string,
  input: unknown,
  caller: ContextCaller,
  prior?: Item,
) {
  const o = options.parse(input);
  const requested = requestedPaidReaders(o);
  if (requested.vision || requested.voice) local(caller);
  const next = effective(o, prior);
  if (requested.vision && next.mode === 'model' && (!next.model || !d.vision(next.model)))
    throw new KodaError('knowledge.ocr_model_invalid');
  if (requested.voice && next.transcribe && !d.voicePaths(agentId).transcription)
    throw new KodaError('voice.unavailable');
  return next;
}
export interface Source {
  kind: Item['kind'];
  origin: Item['origin'];
  name: string;
  location: string;
  brand?: Item['source_brand'];
  account?: string | null | undefined;
  selection?: string | null;
  blob?: string | null;
  size?: number | null;
  untrusted?: boolean;
  media?: ReturnType<typeof reading>;
}
function create(d: KnowledgeDeps, tx: WriteTx, agentId: string, s: Source) {
  agent(d, agentId);
  if (
    Number(
      tx.conn.prepare('SELECT count(*) FROM knowledge_items WHERE agent_id=?').pluck().get(agentId),
    ) >= 200
  )
    throw new KodaError('knowledge.limit_reached');
  const id = d.ids.next('kno'),
    now = d.clock.now();
  accountUpload(d, tx, agentId, s.blob, s.size);
  tx.conn
    .prepare(
      `INSERT INTO knowledge_items(id,agent_id,kind,origin,name,location,source_brand,source_account_id,source_selection,blob_id,size_bytes,force_taint,read_images,ocr_model_id,transcribe_media,added_at,updated_at)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      id,
      agentId,
      s.kind,
      s.origin,
      d.redactor.redact(s.name).text.slice(0, 200),
      s.location,
      s.brand ?? null,
      s.account ?? null,
      s.selection ?? null,
      s.blob ?? null,
      s.size ?? null,
      Number(!!s.untrusted),
      s.media?.mode ?? 'off',
      s.media?.model ?? null,
      Number(!!s.media?.transcribe),
      now,
      now,
    );
  const item = requireItem(d, id);
  publishEvent(d, tx, 'knowledge.added', 'system', payload(item));
  return item;
}
export function bind(d: KnowledgeDeps, tx: WriteTx, agentId: string, s: Source) {
  const item = create(d, tx, agentId, s);
  enqueue(d, tx, item);
  return item;
}

export function admission(d: KnowledgeDeps) {
  const conn = d.db.conn;
  function link(agentId: string, url: string): Source {
    const location = address(d, url);
    if (
      conn
        .prepare(
          "SELECT 1 FROM knowledge_items WHERE agent_id=? AND origin='url' AND location=? AND status!='deleting'",
        )
        .get(agentId, location)
    )
      throw new KodaError('knowledge.duplicate');
    return { kind: 'link', origin: 'url', location, name: location };
  }

  function importLink(tx: WriteTx, agentId: string, url: string) {
    const item = bind(d, tx, agentId, { ...link(agentId, url), untrusted: true });
    invalidate(d, tx, agentId);
    return item.id;
  }
  function importFile(tx: WriteTx, agentId: string, blobId: string, name: string) {
    const owner = uploadOwner(tx, agentId, blobId);
    if (owner && owner.status !== 'deleting') throw new KodaError('knowledge.duplicate');
    const info = d.blobs.resolve(blobId);
    if (!info) throw new KodaError('blob.not_found');
    const row = bind(d, tx, agentId, {
      kind: 'file',
      origin: 'upload',
      name,
      location: name,
      blob: blobId,
      size: info.size,
      untrusted: true,
    });
    d.blobs.addRef(tx, blobId, { kind: 'knowledge_item', id: row.id });
    invalidate(d, tx, agentId);
    return row.id;
  }
  function copyItems(tx: WriteTx, from: string, to: string) {
    const items = conn
      .prepare("SELECT * FROM knowledge_items WHERE agent_id=? AND status!='deleting'")
      .all(from) as Item[];
    for (const i of items) {
      const item = create(d, tx, to, {
        kind: i.kind,
        origin: i.origin,
        name: i.name,
        location: i.location,
        account: i.source_account_id,
        brand: i.source_brand,
        selection: i.source_selection,
        blob: i.blob_id,
        size: i.size_bytes,
        untrusted: !!i.force_taint,
        media: { mode: i.read_images, model: i.ocr_model_id, transcribe: !!i.transcribe_media },
      });
      if (i.blob_id) d.blobs.addRef(tx, i.blob_id, { kind: 'knowledge_item', id: item.id });
      if (i.last_synced_at !== null) {
        conn
          .prepare(
            "UPDATE knowledge_items SET status='indexed',doc_count=?,skipped_count=?,last_synced_at=?,next_sync_at=?,sync_cursor=?,etag=?,last_modified=? WHERE id=?",
          )
          .run(
            i.doc_count,
            i.skipped_count,
            i.last_synced_at,
            i.next_sync_at,
            i.sync_cursor,
            i.etag,
            i.last_modified,
            item.id,
          );
        copyRows(d, tx, i, item);
      }
      // A published index can coexist with a refresh whose last charge is uncertain.
      if (copyCheckpoints(d, tx, i, item)) {
        rememberMode(d, tx, item.id, forced(d, i.id));
        fail(d, tx, item, interrupted());
      } else if (i.last_synced_at === null) enqueue(d, tx, item);
    }
    if (items.length) invalidate(d, tx, to);
  }

  return { link, importFile, importLink, copyItems };
}

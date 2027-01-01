import * as z from 'zod';
import { MessageAttachmentSchema } from '@koda/contracts/entities/message';
import { AudioBlockSchema } from '@koda/contracts/entities/message-blocks';
import { ModelIdSchema } from '@koda/contracts/entities/model';
import { UploadRefSchema } from '@koda/contracts/entities/uploads';
import { LinkFileSchema } from '@koda/contracts/link/shared';
import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import { blobUrl } from './blobs';
import { decodeFlags, receipt } from './receipts';
import { FILE_BYTES, MESSAGE_BYTES, Waveform } from './media-schema';
import type { Attachments, UploadClaims } from './ports';
import type { UploadResources } from './resources';
import type { BlobVisibility } from './blob-owners';
import { blockImages } from './block-images';
import { recordingIndex } from './owner-queries';

const row = UploadRefSchema.pick({ name: true, mime: true, blobId: true }).extend({
  ord: z.int().min(0).max(9),
  sizeBytes: z.int().nonnegative().max(FILE_BYTES),
  width: z.int().nonnegative().nullable(),
  height: z.int().nonnegative().nullable(),
  durationMs: z.int().nonnegative().nullable(),
  pageCount: z.int().nonnegative().nullable(),
  flags: z.string().max(8192),
});
export type FileRow = z.infer<typeof row>;
const location = z.object({
  conversationId: z.string(),
  agentId: z.string().nullable(),
  bridge: z.int(),
});
export type Location = z.infer<typeof location>;
export function messageLocation(deps: UploadResources, messageId: string) {
  const result = deps.db.conn
    .prepare(
      `SELECT c.id AS conversationId,c.lead_agent_id AS agentId,
    (c.origin='bridge' AND m.author_kind='user') AS bridge FROM messages m JOIN conversations c ON c.id=m.conversation_id
    WHERE m.id=? AND m.status!='deleted'`,
    )
    .get(messageId);
  const found = location.safeParse(result);
  if (!found.success) throw new KodaError('blob.forbidden');
  return found.data;
}
const owner = (id: string, index: number) => ({
  kind: 'attachment' as const,
  id: id + ':' + index,
});

export function attachmentStore(
  deps: UploadResources,
  claims: UploadClaims,
  visibility: BlobVisibility,
) {
  const { blobs, db, clock, quota } = deps;
  const images = blockImages(deps);
  const rows = db.conn
    .prepare(`SELECT ord,blob_id AS blobId,name,mime,size_bytes AS sizeBytes,width,height,
  duration_ms AS durationMs,page_count AS pageCount,flags FROM message_attachments WHERE message_id=? ORDER BY ord`);
  const files = (id: string) => rows.all(id).map((r) => row.parse(r));
  const insert = db.conn
    .prepare(`INSERT INTO message_attachments(message_id,ord,blob_id,name,mime,size_bytes,width,height,duration_ms,page_count,flags)
  VALUES(@messageId,@ord,@blobId,@name,@mime,@sizeBytes,@width,@height,@durationMs,@pageCount,@flags)`);
  function charge(tx: WriteTx, messageId: string, bytes: number) {
    if (!bytes) return;
    const info = messageLocation(deps, messageId);
    if (info.bridge && info.agentId) quota.applyDelta(tx, info.agentId, { artifacts: bytes });
  }
  const attach: Attachments['attach'] = (tx, principal, id, uploads, choices) => {
    if (!uploads.length) return;
    if (uploads.length > 10) throw new KodaError('upload.too_large');
    const location = messageLocation(deps, id);
    if (
      principal !== 'local-desktop' &&
      principal !== 'system' &&
      !visibility.conversation(principal, location.conversationId)
    )
      throw new KodaError('blob.forbidden');
    const refs = uploads.map(({ uploadId }) => claims.inspect(principal, uploadId));
    const bytes = refs.reduce((sum, file) => sum + file.sizeBytes, 0);
    if (bytes > MESSAGE_BYTES) throw new KodaError('upload.too_large');
    refs.forEach(
      (
        { uploadId, mime, flags, blobId, name, sizeBytes, width, height, durationMs, pageCount },
        ord,
      ) => {
        const meta = decodeFlags(receipt(tx, principal, uploadId, clock.now()).flags);
        const transcribeWith = choices?.get(ord);
        const audio = mime.startsWith('audio/');
        const peaks = uploads[ord]?.waveform;
        if (peaks && (!audio || !Waveform.safeParse(peaks).success))
          throw new KodaError('rpc.invalid_input');
        if (transcribeWith && (!audio || !ModelIdSchema.safeParse(transcribeWith).success))
          throw new KodaError('rpc.invalid_input');
        claims.claim(tx, principal, uploadId, owner(id, ord));
        const privateFlags = {
          ...flags,
          waveform: meta.waveform ?? peaks,
          transcribeWith,
          bridgeVoice: location.bridge && audio ? true : undefined,
        };
        insert.run({
          messageId: id,
          ord,
          blobId,
          name,
          mime,
          sizeBytes,
          width: width ?? null,
          height: height ?? null,
          durationMs: durationMs ?? null,
          pageCount: pageCount ?? null,
          flags: JSON.stringify(privateFlags),
        });
      },
    );
    charge(tx, id, bytes);
  };
  function verifiedAudio(tx: WriteTx, id: string) {
    const found = tx.conn
      .prepare(
        `select m.blocks from messages m join conversations c on c.id=m.conversation_id
       where m.id=? and c.origin='import' and m.run_id is null and m.status<>'deleted'`,
      )
      .pluck()
      .get(id);
    if (typeof found !== 'string') throw new KodaError('rpc.invalid_input');
    const blocks = z.array(z.unknown()).max(200).parse(JSON.parse(found));
    return blocks.flatMap((block, index) => {
      const parsed = AudioBlockSchema.safeParse(block);
      return parsed.success && parsed.data.blobId
        ? [{ index, blobId: parsed.data.blobId, waveform: parsed.data.waveform }]
        : [];
    });
  }

  function uploadedWave(
    file: z.infer<typeof MessageAttachmentSchema>,
    next: ReturnType<typeof verifiedAudio>[number] | undefined,
  ) {
    // Uploaded recordings precede speech. Later blocks with identical bytes can have their own owner.
    const wave = Waveform.safeParse(next?.waveform);
    return file.mime.startsWith('audio/') &&
      file.durationMs &&
      next?.blobId === file.blobId &&
      wave.success
      ? wave.data
      : undefined;
  }

  function importedFile(
    file: z.infer<typeof MessageAttachmentSchema>,
    ord: number,
    next: ReturnType<typeof verifiedAudio>[number] | undefined,
  ) {
    if (!file.blobId || blobs.resolve(file.blobId)?.size !== file.sizeBytes)
      throw new KodaError('rpc.invalid_input');
    const waveform = uploadedWave(file, next);
    const stored = row.safeParse({
      blobId: file.blobId,
      name: file.name,
      mime: file.mime,
      sizeBytes: file.sizeBytes,
      ord,
      width: file.width ?? null,
      height: file.height ?? null,
      durationMs: file.durationMs ?? null,
      pageCount: file.pageCount ?? null,
      flags: JSON.stringify({ ...file.flags, waveform }),
    });
    if (!stored.success) throw new KodaError('rpc.invalid_input');
    return stored.data;
  }

  const importHistory: Attachments['import'] = (tx, id, files) => {
    const audio = verifiedAudio(tx, id);
    images.bind(tx, id);
    const recordings = new Set<number>();
    const recording = db.conn.prepare(recordingIndex).pluck();
    const input = MessageAttachmentSchema.array().max(10).safeParse(files);
    if (!input.success) throw new KodaError('rpc.invalid_input');
    let total = 0;
    for (const [ord, file] of input.data.entries()) {
      total += file.sizeBytes;
      if (total > MESSAGE_BYTES) throw new KodaError('upload.too_large');
      const stored = importedFile(file, ord, audio[recordings.size]);
      insert.run({ ...stored, messageId: id });
      blobs.addRef(tx, stored.blobId, owner(id, ord));
      const index = recording.get(id, ord, stored.blobId);
      if (typeof index === 'number') recordings.add(index);
    }
    for (const { index, blobId } of audio) {
      if (recordings.has(index)) continue;
      if (!blobs.resolve(blobId)) throw new KodaError('rpc.invalid_input');
      blobs.addRef(tx, blobId, { kind: 'audio_block', id: id + ':' + index });
    }
  };
  function audioRefs(id: string) {
    return db.conn
      .prepare(
        `SELECT owner_id,blob_id FROM blob_refs WHERE owner_kind='audio_block' AND substr(owner_id,1,?)=?`,
      )
      .all(id.length + 1, id + ':')
      .map((v) => z.object({ owner_id: z.string(), blob_id: z.string() }).parse(v));
  }
  function release(tx: WriteTx, id: string) {
    const all = files(id);
    charge(tx, id, -all.reduce((sum, file) => sum + file.sizeBytes, 0));
    for (const file of all) blobs.removeRef(tx, file.blobId, owner(id, file.ord));
    for (const ref of audioRefs(id))
      blobs.removeRef(tx, ref.blob_id, { kind: 'audio_block', id: ref.owner_id });
    images.release(tx, id);
    tx.conn
      .prepare(
        'delete from native_tool_files where step_id in (select id from steps where message_id=?)',
      )
      .run(id);
    tx.conn
      .prepare(
        'delete from tool_result_images where step_id in (select id from steps where message_id=?)',
      )
      .run(id);
    tx.conn.prepare('DELETE FROM message_attachments WHERE message_id=?').run(id);
    tx.conn.prepare('DELETE FROM mirror_blobs WHERE message_id=?').run(id);
  }
  function copy(tx: WriteTx, sourceId: string, id: string) {
    const all = files(sourceId);
    images.copy(tx, sourceId, id);
    charge(
      tx,
      id,
      all.reduce((sum, file) => sum + file.sizeBytes, 0),
    );
    for (const file of all) {
      const { flags, waveform, bridgeVoice } = decodeFlags(file.flags);
      insert.run({
        ...file,
        messageId: id,
        flags: JSON.stringify({ ...flags, waveform, bridgeVoice }),
      });
      blobs.addRef(tx, file.blobId, owner(id, file.ord));
    }
    tx.conn
      .prepare(
        `INSERT INTO mirror_blobs(message_id,blob_id,ord,file_json)
          SELECT ?,blob_id,ord,file_json FROM mirror_blobs WHERE message_id=?`,
      )
      .run(id, sourceId);
    for (const ref of audioRefs(sourceId))
      blobs.addRef(tx, ref.blob_id, {
        kind: 'audio_block',
        id: id + ref.owner_id.slice(sourceId.length),
      });
  }
  const elsewhere = db.conn
    .prepare(
      'select file_json from mirror_blobs where message_id = ? and ord is not null order by ord',
    )
    .pluck();
  const show = (file: { blobId: string; mime: string }) =>
    blobUrl(file.blobId, file.mime.startsWith('image/') ? 'display-image' : undefined);
  const list: Attachments['list'] = (id) => [
    ...files(id).map((file) =>
      MessageAttachmentSchema.parse({
        ...file,
        url: show(file),
        width: file.width ?? undefined,
        height: file.height ?? undefined,
        pageCount: file.pageCount ?? undefined,
        durationMs: file.durationMs ?? undefined,
        flags: decodeFlags(file.flags).flags,
      }),
    ),
    // Files that are still on the host of the conversation (L24b §4.5).
    ...(elsewhere.all(id) as string[]).map((json) => {
      const { waveform: _peaks, ...file } = LinkFileSchema.parse(JSON.parse(json));
      return MessageAttachmentSchema.parse({ ...file, url: show(file) });
    }),
  ];
  const audio: Attachments['audio'] = (id) =>
    files(id).flatMap((file) => {
      const { waveform } = decodeFlags(file.flags);
      if (!waveform || !file.durationMs || !file.mime.startsWith('audio/')) return [];
      return [
        AudioBlockSchema.parse({
          type: 'audio',
          blobId: file.blobId,
          src: blobUrl(file.blobId),
          title: file.name.slice(0, 500),
          waveform,
          durationSeconds: Math.round(file.durationMs / 1000),
        }),
      ];
    });
  return {
    attach,
    release,
    copy,
    list,
    audio,
    files,
    import: importHistory,
    renderImages: images.render,
    discardImages: images.release,
  };
}
export type AttachmentStore = ReturnType<typeof attachmentStore>;

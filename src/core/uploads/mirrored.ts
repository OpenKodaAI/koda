import { LinkFileSchema, MESSAGE_FILES, type LinkFile } from '@koda/contracts/link/shared';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import { MESSAGE_BYTES } from './media-schema';
import type { HeldUpload, MirroredFiles, UploadClaims } from './ports';
import { decodeFlags, receipt } from './receipts';
import type { UploadResources } from './resources';
import { imageQuery } from './image-query';

/**
 * The files of a message that lives on a host (L24b §4.5). On its way there a file belongs to the
 * run that carries it. A message that comes back names its files by their digests. A digest is a
 * claim: the message gets a file at once only when this session took it to the host. Every other
 * one waits in `mirror_blobs` until the host has sent its bytes, also when they are here already,
 * because what a message shows is what its host may read and gets with the next bundle (R5319). A
 * row of `blobs` is never written from what a host says (AC 72).
 */

const attachment = (messageId: string, ord: number) => ({
  kind: 'attachment' as const,
  id: `${messageId}:${ord}`,
});
const carried = (runId: string, ord: number) => ({
  kind: 'host_run' as const,
  id: `${runId}:${ord}`,
});

/** The message or the run that an owner of a blob names. */
const NAMED = "substr(b.owner_id, 1, instr(b.owner_id, ':') - 1)";

function carriedBy(from: Pick<WriteTx, 'conn'>, runId: string) {
  return from.conn
    .prepare(
      "select blob_id, owner_id from blob_refs where owner_kind = 'host_run' and owner_id glob ?",
    )
    .all(`${runId}:*`) as { blob_id: string; owner_id: string }[];
}

interface Waiting {
  message_id: string;
  ord: number | null;
  file_json: string | null;
}

export function createMirroredFiles(deps: UploadResources, claims: UploadClaims): MirroredFiles {
  const { db, blobs, clock } = deps;
  const stored = db.conn.prepare(
    `select blob_id as blobId, name, mime, size_bytes as sizeBytes, width, height,
       duration_ms as durationMs, page_count as pageCount, flags
       from message_attachments where message_id = ? order by ord`,
  );
  const waiting = db.conn
    .prepare(
      'select file_json from mirror_blobs where message_id = ? and ord is not null order by ord',
    )
    .pluck();
  const images = db.conn.prepare(imageQuery(true));
  // The query opens every block seven times, and most messages have no picture.
  const mayShow = db.conn.prepare("select 1 from messages where id = ? and instr(blocks, 'blb_')");
  const ownerIn = (column: 'session_id' | 'conversation_id') =>
    db.conn.prepare(
      `select 1 from blob_refs b
         left join messages m on b.owner_kind = 'attachment' and m.id = ${NAMED}
         left join runs r on b.owner_kind = 'host_run' and r.id = ${NAMED}
        where b.blob_id = @blobId and coalesce(m.${column}, r.${column}) = @id limit 1`,
    );
  const inSession = ownerIn('session_id');
  const inConversation = ownerIn('conversation_id');
  const conversationOf = db.conn.prepare('select conversation_id from runs where id = ?').pluck();
  const taken = db.conn.prepare(
    'select 1 from message_attachments where message_id = ? and ord = ?',
  );
  const shown = db.conn.prepare(
    'select 1 from message_attachments where message_id = ? and blob_id = ? limit 1',
  );
  const pictured = db.conn.prepare(
    "select 1 from blob_refs where blob_id = ? and owner_kind = 'image_block' and owner_id = ?",
  );

  const here = (blobId: string) => blobs.info(blobId)?.status === 'ok';

  function attach(tx: WriteTx, messageId: string, ord: number, file: LinkFile) {
    tx.conn
      .prepare(
        `insert or ignore into message_attachments(message_id, ord, blob_id, name, mime, size_bytes,
           width, height, duration_ms, page_count, flags) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        messageId,
        ord,
        file.blobId,
        file.name,
        file.mime,
        file.sizeBytes,
        file.width ?? null,
        file.height ?? null,
        file.durationMs ?? null,
        file.pageCount ?? null,
        JSON.stringify(file.waveform ? { waveform: file.waveform } : {}),
      );
    blobs.addRef(tx, file.blobId, attachment(messageId, ord));
  }

  function wait(tx: WriteTx, messageId: string, blobId: string, ord?: number, file?: LinkFile) {
    tx.conn
      .prepare(
        'insert or ignore into mirror_blobs(message_id, blob_id, ord, file_json) values (?, ?, ?, ?)',
      )
      .run(messageId, blobId, ord ?? null, file ? JSON.stringify(file) : null);
  }

  /** The pictures inside the message, by the same rule as for a message of this Core. */
  function bindImages(tx: WriteTx, messageId: string, mine: (blobId: string) => boolean) {
    if (!mayShow.get(messageId)) return;
    const rows = images.all({ message: messageId }) as { owner_id: string; blob_id: string }[];
    for (const { owner_id, blob_id } of rows) {
      if (pictured.get(blob_id, owner_id)) continue;
      if (mine(blob_id)) blobs.addRef(tx, blob_id, { kind: 'image_block', id: owner_id });
      else wait(tx, messageId, blob_id);
    }
  }

  function bindFiles(
    tx: WriteTx,
    messageId: string,
    files: readonly LinkFile[],
    mine: (blobId: string) => boolean,
  ) {
    for (const [ord, file] of files.entries()) {
      if (taken.get(messageId, ord)) continue;
      if (mine(file.blobId)) attach(tx, messageId, ord, file);
      else wait(tx, messageId, file.blobId, ord, file);
    }
  }

  const holds = (sessionId: string, blobId: string) =>
    here(blobId) && inSession.get({ blobId, id: sessionId }) !== undefined;

  function describe(principal: Principal, uploads: readonly HeldUpload[]): LinkFile[] {
    if (uploads.length > MESSAGE_FILES) throw new KodaError('upload.too_large');
    const files = uploads.map(({ uploadId, waveform }) => {
      const { flags: _flags, uploadId: _id, ...file } = claims.inspect(principal, uploadId);
      const peaks = decodeFlags(receipt(db, principal, uploadId, clock.now()).flags).waveform;
      const drawn = file.mime.startsWith('audio/') ? (peaks ?? waveform) : undefined;
      return LinkFileSchema.parse({ ...file, ...(drawn ? { waveform: drawn } : {}) });
    });
    if (files.reduce((sum, file) => sum + file.sizeBytes, 0) > MESSAGE_BYTES)
      throw new KodaError('upload.too_large');
    return files;
  }

  function keep(tx: WriteTx, runIds: readonly string[], files: readonly LinkFile[]) {
    for (const runId of runIds)
      for (const [ord, file] of files.entries())
        if (here(file.blobId)) blobs.addRef(tx, file.blobId, carried(runId, ord));
  }
  /** What a message of the conversation has. A file that still waits for its host is not taken. */
  function keepOwn(tx: WriteTx, runIds: readonly string[], files: readonly LinkFile[]) {
    const id = runIds[0] === undefined ? null : (conversationOf.get(runIds[0]) ?? null);
    for (const runId of runIds)
      for (const [ord, { blobId }] of files.entries())
        if (here(blobId) && inConversation.get({ blobId, id }))
          blobs.addRef(tx, blobId, carried(runId, ord));
  }

  function of(messageId: string): LinkFile[] {
    const ready = (stored.all(messageId) as Record<string, unknown>[]).map((row) => {
      const { flags, ...file } = row;
      const { waveform } = decodeFlags(String(flags));
      const known = Object.entries(file).filter(([, value]) => value !== null);
      return LinkFileSchema.parse({
        ...Object.fromEntries(known),
        ...(waveform ? { waveform } : {}),
      });
    });
    const missing = (waiting.all(messageId) as string[]).map((file) =>
      LinkFileSchema.parse(JSON.parse(file)),
    );
    return [...ready, ...missing];
  }

  return {
    describe,
    keep: keepOwn,
    of,
    holds,
    shows: (messageId, blobId) => here(blobId) && shown.get(messageId, blobId) !== undefined,
    carried: (runId) => carriedBy(db, runId).map((row) => row.blob_id),
    hold(tx, principal, runIds, uploads) {
      const files = describe(principal, uploads);
      keep(tx, runIds, files);
      const [first] = runIds;
      if (!first) throw new KodaError('rpc.invalid_input');
      for (const [ord, { uploadId }] of uploads.entries())
        claims.claim(tx, principal, uploadId, carried(first, ord));
      return files;
    },
    drop(tx, runId) {
      for (const row of carriedBy(tx, runId))
        blobs.removeRef(tx, row.blob_id, { kind: 'host_run', id: row.owner_id });
    },
    bind(tx, messageId, files) {
      bindFiles(tx, messageId, files, here);
      bindImages(tx, messageId, here);
    },
    copied(tx, sessionId, messageId, files) {
      bindFiles(tx, messageId, files, (blobId) => holds(sessionId, blobId));
    },
    pictures(tx, sessionId, messageId) {
      bindImages(tx, messageId, (blobId) => holds(sessionId, blobId));
    },
    arrived(tx, hostId, blobId) {
      // Another host that names the same digest has shown nothing. The copy of a conversation on
      // this computer has it from the host of the first one.
      const rows = tx.conn
        .prepare(
          `delete from mirror_blobs where blob_id = @blobId and exists (
             select 1 from messages m join sessions s on s.id = m.session_id
              where m.id = mirror_blobs.message_id and (s.host_id = @hostId or s.host_id is null))
           returning message_id, ord, file_json`,
        )
        .all({ blobId, hostId }) as Waiting[];
      for (const row of rows)
        if (row.ord === null || row.file_json === null)
          bindImages(tx, row.message_id, (id) => id === blobId);
        else attach(tx, row.message_id, row.ord, LinkFileSchema.parse(JSON.parse(row.file_json)));
      return [...new Set(rows.map((row) => row.message_id))];
    },
  };
}

import { readFile } from 'node:fs/promises';
import type { Db, WriteTx } from '../../db';
import { KodaError, toIso, type Clock } from '../../kernel';
import type { Blobs } from '../../storage';
import type { FrameStore } from '../ports';
import type { FrameEncoder } from './encoder';
import type { EncodedPreview } from './messages';

export const FRAME_OWNER = 'computer_frame';
const OWNER = FRAME_OWNER;
const DAY_MS = 86_400_000;
/** L23 §5.10. */
export const MAX_SESSION_BYTES = 500 * 1024 * 1024;

export interface Frames extends FrameStore {
  /** The picture of an action, or null when it is no longer kept. */
  kept(computerSessionId: string, blobId: string): boolean;
  /** `preview` with its size. */
  previewOf(computerSessionId: string): Promise<(EncodedPreview & { at: string }) | null>;
  /** After the end of a session nobody watches it. */
  forget(computerSessionId: string): void;
  close(): Promise<void>;
}

interface Kept {
  blob_id: string;
  size_bytes: number;
}

/** After a picture came or went: how many there were, and what the kept ones take. */
export function countFrames(tx: WriteTx, sessionId: string, stored: 0 | 1): void {
  tx.conn
    .prepare(
      `UPDATE computer_sessions SET frame_count = frame_count + @stored, frame_bytes = (
         SELECT coalesce(sum(b.size_bytes), 0) FROM blob_refs r JOIN blobs b ON b.id = r.blob_id
          WHERE r.owner_kind = @owner AND r.owner_id = @id) WHERE id = @id`,
    )
    .run({ stored, owner: OWNER, id: sessionId });
}

/**
 * The pictures of the sessions (L23 §5.3, §5.10). A picture is a blob that its session owns. The
 * session log names it and is never written again, so a released one reads as "no longer kept".
 */
export function createFrameStore(deps: {
  db: Db;
  clock: Clock;
  blobs: Pick<Blobs, 'put' | 'removeRef' | 'resolve'>;
  encoder: FrameEncoder;
  /** `computer.frames.retentionDays`. 0 keeps them. */
  retentionDays(): number;
  maxBytes?: number;
}): Frames {
  const { db, clock, blobs, encoder } = deps;
  const maxBytes = deps.maxBytes ?? MAX_SESSION_BYTES;
  const c = db.conn;
  /** The last picture of a session that lives. Its bytes are read again only for a viewer. */
  const last = new Map<
    string,
    { stored: string; at: string; preview?: Promise<EncodedPreview | null> }
  >();
  const queues = new Map<string, Promise<unknown>>();

  const live = c
    .prepare<[string], number>("SELECT 1 FROM computer_sessions WHERE id = ? AND state <> 'ended'")
    .pluck();
  const keptOf = c.prepare<[string, string], Kept>(
    `SELECT r.blob_id, b.size_bytes FROM blob_refs r JOIN blobs b ON b.id = r.blob_id
      WHERE r.owner_kind = ? AND r.owner_id = ? ORDER BY r.created_at, r.rowid`,
  );
  const has = c
    .prepare<[string, string, string], number>(
      'SELECT 1 FROM blob_refs WHERE blob_id = ? AND owner_kind = ? AND owner_id = ?',
    )
    .pluck();
  // A session can go with its conversation. Its pictures have no reader then.
  const expired = c.prepare<[string, number], { blob_id: string; owner_id: string }>(
    `SELECT r.blob_id, r.owner_id FROM blob_refs r
      WHERE r.owner_kind = ? AND (r.created_at < ?
        OR NOT EXISTS (SELECT 1 FROM computer_sessions s WHERE s.id = r.owner_id))`,
  );

  function release(tx: WriteTx, sessionId: string, ids: readonly string[]) {
    for (const id of ids) blobs.removeRef(tx, id, { kind: OWNER, id: sessionId });
    countFrames(tx, sessionId, 0);
  }

  const store: Frames = {
    async save({ computerSessionId: id, frame, limits, modelFormat }) {
      const before = queues.get(id) ?? Promise.resolve();
      const work = before.then(async () => {
        const encoded = await encoder.frame(frame, limits, modelFormat);
        // The session ended while the worker had the picture: nobody asks for it.
        if (!live.get(id)) throw new KodaError('computer.ended');
        const { id: stored } = await blobs.put(
          encoded.stored,
          { kind: OWNER, id },
          {
            mime: 'image/webp',
            bind(tx, blobId) {
              // The same picture again is the newest one.
              tx.conn
                .prepare(
                  `UPDATE blob_refs SET created_at = ? WHERE blob_id = ? AND owner_kind = ?
                     AND owner_id = ?`,
                )
                .run(clock.now(), blobId, OWNER, id);
              countFrames(tx, id, 1);
            },
          },
        );
        if (live.get(id)) last.set(id, { stored, at: toIso(clock.now()) });
        const { forModel, widthPx, heightPx, scale } = encoded;
        return { stored, forModel, widthPx, heightPx, scale };
      });
      const settled = work.catch(() => undefined);
      queues.set(id, settled);
      void settled.then(() => {
        if (queues.get(id) === settled) queues.delete(id);
      });
      return work;
    },
    async previewOf(id) {
      const picture = last.get(id);
      if (!picture) return null;
      picture.preview ??= (async () => {
        const file = blobs.resolve(picture.stored);
        return file ? encoder.preview(await readFile(file.path)) : null;
      })().catch(() => null);
      const encoded = await picture.preview;
      return encoded ? { ...encoded, at: picture.at } : null;
    },
    async preview(id) {
      const picture = await store.previewOf(id);
      return picture ? { jpeg: picture.jpeg, at: picture.at } : null;
    },
    thin(id) {
      const pictures = keptOf.all(OWNER, id);
      const total = pictures.reduce((sum, { size_bytes }) => sum + size_bytes, 0);
      if (total <= maxBytes || pictures.length < 2) return;
      // The newest stays: the person may look at it now.
      const older = pictures.slice(0, -1).filter((_, index) => index % 2 === 0);
      db.write((tx) =>
        release(
          tx,
          id,
          older.map(({ blob_id }) => blob_id),
        ),
      );
    },
    releaseExpired() {
      const days = deps.retentionDays();
      const rows = expired.all(OWNER, days === 0 ? 0 : clock.now() - days * DAY_MS);
      if (rows.length === 0) return 0;
      const bySession = new Map<string, string[]>();
      for (const { owner_id, blob_id } of rows) {
        const pictures = bySession.get(owner_id);
        if (pictures) pictures.push(blob_id);
        else bySession.set(owner_id, [blob_id]);
      }
      db.write((tx) => {
        for (const [id, pictures] of bySession) release(tx, id, pictures);
      });
      return rows.length;
    },
    kept: (id, blobId) => has.get(blobId, OWNER, id) !== undefined,
    forget: (id) => void last.delete(id),
    async close() {
      last.clear();
      await encoder.close();
    },
  };
  return store;
}

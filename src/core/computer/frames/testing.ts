import { createHash } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from '../../db';
import type { Clock } from '../../kernel';
import type { Blobs } from '../../storage';
import type { RawFrame } from '../ports';

/** Test helpers of the pictures. Not in `index.ts`. */

/** The tables of the blobs with files in `dir`. The real store is tested in `core/storage`. */
export function fakeBlobs(db: Db, clock: Clock, dir: string) {
  const file = (id: string) => join(dir, id);
  const blobs: Pick<Blobs, 'put' | 'removeRef' | 'resolve'> = {
    async put(source, owner, options = {}) {
      if (!(source instanceof Uint8Array)) throw new Error('bytes only');
      const id = `blb_${createHash('sha256').update(source).digest('hex')}`;
      writeFileSync(file(id), source);
      db.write((tx) => {
        tx.conn
          .prepare(
            `INSERT INTO blobs (id, size_bytes, mime, created_at) VALUES (?, ?, ?, ?)
             ON CONFLICT DO NOTHING`,
          )
          .run(id, source.byteLength, options.mime ?? 'application/octet-stream', clock.now());
        tx.conn
          .prepare('INSERT INTO blob_refs VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING')
          .run(id, owner.kind, owner.id, clock.now());
        options.bind?.(tx, id, source.byteLength);
      });
      return { id, sizeBytes: source.byteLength };
    },
    removeRef(tx, id, owner) {
      tx.conn
        .prepare('DELETE FROM blob_refs WHERE blob_id = ? AND owner_kind = ? AND owner_id = ?')
        .run(id, owner.kind, owner.id);
      if (!tx.conn.prepare('SELECT 1 FROM blob_refs WHERE blob_id = ?').get(id))
        rmSync(file(id), { force: true });
    },
    resolve(id) {
      const row = db.conn
        .prepare(
          'SELECT size_bytes AS size, mime FROM blobs WHERE id = ? AND zero_ref_since IS NULL',
        )
        .get(id) as { size: number; mime: string } | undefined;
      return row && { path: file(id), ...row };
    },
  };
  return blobs;
}

/** A screen of one colour, as main sends it. */
export function screen(
  widthPx: number,
  heightPx: number,
  [r, g, b]: readonly [number, number, number] = [10, 120, 240],
): Extract<RawFrame, { format: 'bgra' }> {
  const data = new Uint8Array(widthPx * heightPx * 4);
  for (let at = 0; at < data.length; at += 4) data.set([b, g, r, 0], at);
  return { format: 'bgra', data, widthPx, heightPx };
}

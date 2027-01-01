import * as z from 'zod';
import { BlobIdSchema } from '@koda/contracts/entities/storage';
import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import type { InlinePage } from './ports';
import { DAY } from './receipts';
import { readTimestamp } from './owner-queries';
import type { UploadResources } from './resources';
import { readBlob } from './source';

type ImageVariant = 'model-image' | 'display-image' | 'thumbnail';
type Kind = ImageVariant | 'pdf-text' | 'transcript' | 'waveform' | 'page-inline';
interface Key {
  source: string;
  kind: Kind;
  params: string;
}
interface Variant {
  data: Uint8Array;
  mime: string;
  width?: number;
  height?: number;
  omitted?: string[];
}
type Guard = () => void;
const cacheRow = z.object({ blob_id: BlobIdSchema, meta: z.string() });
const staleRow = cacheRow.extend({
  source_blob_id: BlobIdSchema,
  kind: z.string(),
  params: z.string(),
});
export const RETAIN_MS = 30 * DAY;
const imageParams = {
  'model-image': '2048:jpeg:85',
  'display-image': '4096:jpeg:85',
  thumbnail: '320:jpeg:85',
};
const idOf = ({ source, kind, params }: Key) => `${source}:${kind}:${params}`;

export function createDerivatives(deps: UploadResources) {
  const { clock, db, blobs, mutex } = deps;
  const cached = db.conn
    .prepare(`SELECT d.blob_id,d.meta FROM blob_derivatives d JOIN blob_refs r ON r.blob_id=d.blob_id
   AND r.owner_kind='derivative' AND r.owner_id=? JOIN blobs b ON b.id=d.blob_id WHERE d.source_blob_id=? AND d.kind=? AND d.params=?
   AND b.status='ok' AND ${readTimestamp}>?`);
  function remember(tx: WriteTx, key: Key, id: string, value: Variant) {
    const previous = tx.conn
      .prepare(
        'SELECT blob_id FROM blob_derivatives WHERE source_blob_id=? AND kind=? AND params=?',
      )
      .pluck()
      .get(key.source, key.kind, key.params);
    if (typeof previous === 'string' && previous !== id)
      blobs.removeRef(tx, previous, { kind: 'derivative', id: idOf(key) });
    const { mime, width, height } = value;
    tx.conn
      .prepare(
        `INSERT INTO blob_derivatives(source_blob_id,kind,params,blob_id,meta) VALUES(?,?,?,?,?)
     ON CONFLICT(source_blob_id,kind,params) DO UPDATE SET blob_id=excluded.blob_id,meta=excluded.meta`,
      )
      .run(
        key.source,
        key.kind,
        key.params,
        id,
        JSON.stringify({ mime, width, height, omitted: value.omitted, readAt: clock.now() }),
      );
  }
  function lookup(key: Key) {
    const row = cacheRow.safeParse(
      cached.get(idOf(key), key.source, key.kind, key.params, clock.now() - RETAIN_MS),
    );
    if (!row.success || !blobs.resolve(row.data.blob_id)) return undefined;
    db.write(({ conn }) =>
      conn
        .prepare(
          `UPDATE blob_derivatives SET meta=json_set(meta,'$.readAt',?) WHERE source_blob_id=? AND kind=? AND params=?`,
        )
        .run(clock.now(), key.source, key.kind, key.params),
    );
    return row.data.blob_id;
  }
  async function get(
    key: Key,
    make: () => Promise<Variant>,
    check: Guard,
    created?: (tx: WriteTx, variant: Variant) => void,
  ) {
    return mutex.run(idOf(key), async () => {
      check();
      const existing = lookup(key);
      if (existing) return existing;
      const variant = await make();
      check();
      const reserve = deps.quota.reserveWorkspace(variant.data.byteLength, 'upload');
      try {
        const { id } = await blobs.put(
          variant.data,
          { kind: 'derivative', id: idOf(key) },
          {
            mime: variant.mime,
            bind(tx, id) {
              check();
              remember(tx, key, id, variant);
              created?.(tx, variant);
            },
          },
        );
        return id;
      } finally {
        reserve.release();
      }
    });
  }
  function image(source: string, kind: ImageVariant, check: Guard, signal?: AbortSignal) {
    return get(
      { source, kind, params: imageParams[kind] },
      async () => {
        const bytes = await readBlob(deps, source);
        check();
        return deps.media.image(bytes, kind, signal);
      },
      check,
    );
  }
  async function text(
    key: Key,
    make: () => Promise<string>,
    check: Guard,
    created?: (tx: WriteTx, text: string) => void,
  ) {
    const id = await get(
      key,
      async () => ({ data: Buffer.from(await make()), mime: 'text/plain' }),
      check,
      created
        ? (tx, variant) => created(tx, Buffer.from(variant.data).toString('utf8'))
        : undefined,
    );
    const data = await readBlob(deps, id);
    check();
    return data.toString('utf8');
  }
  async function expire() {
    const stale = db.conn
      .prepare(
        `SELECT d.* FROM blob_derivatives d JOIN blobs b ON b.id=d.blob_id
    LEFT JOIN blob_refs r ON r.owner_kind='derivative' AND r.blob_id=d.blob_id AND r.owner_id=d.source_blob_id||':'||d.kind||':'||d.params
    WHERE ${readTimestamp}<=?`,
      )
      .all(clock.now() - RETAIN_MS);
    await db.writeBatches(stale, (tx, raw) => {
      const parsed = staleRow.safeParse(raw);
      if (!parsed.success) return;
      const { source_blob_id: source, kind, params, blob_id: id, meta } = parsed.data;
      const deleted = tx.conn
        .prepare(
          'DELETE FROM blob_derivatives WHERE source_blob_id=? AND kind=? AND params=? AND blob_id=? AND meta=?',
        )
        .run(source, kind, params, id, meta);
      if (deleted.changes)
        blobs.removeRef(tx, id, { kind: 'derivative', id: `${source}:${kind}:${params}` });
    });
  }
  async function cachedText(key: Key, check: Guard) {
    check();
    const id = lookup(key);
    if (!id) return undefined;
    const data = await readBlob(deps, id);
    check();
    return data.toString('utf8');
  }
  async function inlinePage(input: InlinePage) {
    const { source, artifactId, version, check } = input;
    const key: Key = { source, kind: 'page-inline', params: artifactId + ':' + version };
    const blobId = await get(
      key,
      async () => ({ ...(await input.make()), mime: 'text/html' }),
      check,
    );
    check();
    const row = cacheRow.safeParse(
      cached.get(idOf(key), source, key.kind, key.params, clock.now() - RETAIN_MS),
    );
    if (!row.success || row.data.blob_id !== blobId) throw new KodaError('blob.not_found');
    const { omitted } = z.object({ omitted: z.array(z.string()) }).parse(JSON.parse(row.data.meta));
    return { blobId, omitted };
  }
  return { image, get, text, cachedText, expire, inlinePage };
}
export type Derivatives = ReturnType<typeof createDerivatives>;

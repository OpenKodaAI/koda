import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { MainCallParams, MainCallResult } from '@koda/contracts/host-bridge';
import { BlobUrlSchema, READ_BYTES } from '@koda/contracts/entities/uploads';
import { unavailable } from './frame-protocol';

type Query = MainCallParams<'blobs.resolve'>;
type BlobResult = NonNullable<MainCallResult<'blobs.resolve'>>;
type Resolve = (query: Query) => Promise<BlobResult | null>;
const raster = /^image\/(?:png|jpeg|webp|avif|gif)$/;

export function parseBlobUrl(raw: string): Query | null {
  if (!BlobUrlSchema.safeParse(raw).success) return null;
  const url = new URL(raw);
  const derivative = url.searchParams.get('d') ?? url.searchParams.get('derivative');
  return derivative === 'display-image' || derivative === 'thumbnail'
    ? { id: url.hostname, derivative }
    : { id: url.hostname };
}

function range(value: string | null, size: number) {
  if (!value) return { start: 0, end: size };
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || !size) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]) + 1, size) : size;
  return start < end ? { start, end } : null;
}

function matches(a: Stats, b: Stats) {
  return (
    b.isFile() &&
    b.nlink === 1 &&
    b.dev === a.dev &&
    b.ino === a.ino &&
    b.size === a.size &&
    b.mtimeMs === a.mtimeMs &&
    b.ctimeMs === a.ctimeMs
  );
}
function validHash(hash: string, query: Query) {
  return /^[a-f0-9]{64}$/.test(hash) && (!!query.derivative || 'blb_' + hash === query.id);
}
async function checked(root: string, item: BlobResult, query: Query) {
  const hash = basename(item.path);
  if (!validHash(hash, query)) return null;
  // The Core names a file below the real folder, and a person can have the data behind a link (R5673).
  const data = await realpath(root);
  const expected = join(data, 'blobs', 'sha256', hash.slice(0, 2), hash.slice(2, 4), hash);
  if (item.path !== expected || (await realpath(expected)) !== expected) return null;
  const prior = await lstat(expected);
  if (!prior.isFile() || prior.nlink !== 1 || prior.size !== item.size) return null;
  const fh = await open(expected, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!matches(prior, await fh.stat())) throw new TypeError('Blob changed');
    const digest = createHash('sha256');
    for await (const bytes of fh.createReadStream({ autoClose: false, start: 0 }))
      digest.update(bytes as Buffer);
    if (digest.digest('hex') !== hash) throw new TypeError('Blob changed');
    return { fh, prior };
  } catch {
    await fh.close();
    return null;
  }
}
async function target(query: Query, resolve: Resolve) {
  let item = await resolve(query);
  if (!item) return null;
  if (!query.derivative && raster.test(item.mime)) {
    query = { ...query, derivative: 'display-image' };
    item = await resolve(query);
  }
  if (!item || (query.derivative && !raster.test(item.mime))) return null;
  const approved = item;
  return {
    item,
    query,
    async active() {
      const current = await resolve(query);
      return (
        current?.path === approved.path &&
        current.mime === approved.mime &&
        current.size === approved.size
      );
    },
  };
}

function stream(fh: FileHandle, start: number, end: number, check: () => Promise<boolean>) {
  let offset = start;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (offset < end) {
          const chunk = Buffer.alloc(Math.min(READ_BYTES, end - offset));
          const { bytesRead } = await fh.read(chunk, 0, chunk.length, offset);
          if (!bytesRead || !(await check())) throw new TypeError('Blob expired');
          offset += bytesRead;
          controller.enqueue(chunk.subarray(0, bytesRead));
        }
        if (offset === end) {
          await fh.close();
          controller.close();
        }
      } catch {
        await fh.close();
        controller.error(new TypeError('Blob unavailable'));
      }
    },
    cancel: () => fh.close(),
  });
}

function responseHeaders(
  mime: string,
  size: number,
  selection: { start: number; end: number },
  partial: boolean,
) {
  const { start, end } = selection;
  const inline = raster.test(mime) || /^(?:audio|video)\//.test(mime);
  return {
    'Content-Type': inline ? mime : 'application/octet-stream',
    'Content-Disposition': inline ? 'inline' : 'attachment',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'no-store',
    'Accept-Ranges': 'bytes',
    'Content-Length': String(end - start),
    ...(partial ? { 'Content-Range': 'bytes ' + start + '-' + (end - 1) + '/' + size } : {}),
  };
}

export async function blobResponse(root: string, request: Request, resolve: Resolve) {
  try {
    const params = parseBlobUrl(request.url);
    if (!params || !['GET', 'HEAD'].includes(request.method)) return unavailable();
    const found = await target(params, resolve);
    if (!found) return unavailable();
    const { item, query, active } = found;
    const header = request.headers.get('Range');
    const selection = range(header, item.size);
    if (!selection)
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': 'bytes */' + item.size },
      });
    const ready = await checked(root, item, query);
    if (!ready) return unavailable();
    const { fh, prior } = ready;
    async function check() {
      return (
        matches(prior, await fh.stat()) &&
        matches(prior, await lstat(item.path)) &&
        (await active())
      );
    }
    const ok = await check().catch(() => false);
    const head = request.method === 'HEAD';
    if (!ok || head) await fh.close();
    if (!ok) return unavailable();
    const body = head ? null : stream(fh, selection.start, selection.end, check);
    return new Response(body, {
      status: header ? 206 : 200,
      headers: responseHeaders(item.mime, item.size, selection, !!header),
    });
  } catch {
    return unavailable();
  }
}

import { KodaError, toKodaError } from '@koda/contracts/errors';
import type { InputOf } from './procedures';
import type { DataLayer } from './data/data-layer';
import type { TransferOptions } from './transfers';
import { decodeBase64 } from './binary';

export type BlobReference = InputOf<'blobs.url'>;
export type ObjectUrl = { url: string; revoke(): void };
interface ReadOptions extends TransferOptions {
  retries?: number;
}
const CHUNK = 262144;
const LIMIT = 64 * 1024 * 1024;
const REF =
  /^koda-blob:\/\/(blb_[a-f0-9]{64})\/?(?:\?(?:d|derivative)=(display-image|thumbnail))?$/;

export function parseBlobRef(ref: string): BlobReference {
  const match = REF.exec(ref);
  if (!match?.[1]) throw new KodaError('blob.forbidden');
  return {
    blobId: match[1],
    ...(match[2] ? { derivative: match[2] as BlobReference['derivative'] } : {}),
  };
}
function address({ blobId, derivative }: BlobReference) {
  const url = 'koda-blob://' + blobId + (derivative ? '?derivative=' + derivative : '');
  if (!REF.test(url)) throw new KodaError('blob.forbidden');
  return url;
}
function check(signal?: AbortSignal) {
  signal?.throwIfAborted();
}

/** Limit simultaneous reads across all consumers in the same window. */
export class BlobAccess {
  private available = 2;
  private readonly waiting: Array<() => void> = [];
  private readonly urls = new Map<string, { url: string; size: number }>();
  private total = 0;
  private access = new AbortController();
  get signal() {
    return this.access.signal;
  }
  constructor(private readonly limit = LIMIT) {}
  async read<T>(task: () => Promise<T>) {
    if (this.available) this.available--;
    else await new Promise<void>((resolve) => this.waiting.push(resolve));
    try {
      return await task();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.available++;
    }
  }
  private remove(key: string) {
    const row = this.urls.get(key);
    if (!row) return;
    URL.revokeObjectURL(row.url);
    this.total -= row.size;
    this.urls.delete(key);
  }
  clear() {
    const prior = this.access;
    this.access = new AbortController();
    prior.abort(new KodaError('blob.forbidden'));
    for (const key of this.urls.keys()) this.remove(key);
  }
  private get(key: string) {
    const row = this.urls.get(key);
    if (!row) return;
    this.urls.delete(key);
    this.urls.set(key, row);
    return row.url;
  }
  async acquire(key: string, load: () => Promise<Blob>): Promise<ObjectUrl> {
    const signal = this.signal;
    let url = this.get(key);
    if (!url) {
      const file = await load();
      check(signal);
      url = this.get(key) ?? this.add(key, file);
    }
    return {
      url,
      revoke: () => {
        if (this.urls.get(key)?.url === url) this.remove(key);
      },
    };
  }
  private add(key: string, file: Blob) {
    if (file.size > this.limit) throw new KodaError('blob.range_invalid');
    while (this.total + file.size > this.limit) {
      const first = this.urls.keys().next().value;
      if (first === undefined) break;
      this.remove(first);
    }
    const url = URL.createObjectURL(file);
    this.urls.set(key, { url, size: file.size });
    this.total += file.size;
    return url;
  }
}
export function dropBlobUrls(layer: DataLayer) {
  layer.blobAccess.clear();
}

async function part(
  layer: DataLayer,
  ref: BlobReference,
  offset: number,
  { signal, retries = 0 }: ReadOptions,
) {
  for (let n = 0; ; n++) {
    check(signal);
    try {
      return await layer.blobAccess.read(() => {
        check(signal);
        return layer.blobChunk({ ...ref, offset, length: CHUNK }, signal);
      });
    } catch (error) {
      check(signal);
      if (!toKodaError(error).retryable || n >= Math.min(2, retries)) throw error;
    }
  }
}
function checkedBytes(text: string, offset: number, total: number) {
  const bytes = decoded(text);
  if (bytes.length > CHUNK || offset + bytes.length > total || (!bytes.length && total !== 0))
    throw new KodaError('blob.range_invalid');
  return bytes;
}
function decoded(text: string) {
  try {
    return new Uint8Array(decodeBase64(text));
  } catch {
    throw new KodaError('blob.range_invalid');
  }
}
async function collect(layer: DataLayer, ref: BlobReference, input: ReadOptions, limit: number) {
  const access = layer.blobAccess.signal;
  const options = {
    ...input,
    signal: input.signal ? AbortSignal.any([access, input.signal]) : access,
  };
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let total: number | undefined;
  let mime: string | undefined;
  let offset = 0;
  do {
    const response = await part(layer, ref, offset, options);
    check(options.signal);
    total ??= response.totalBytes;
    mime ??= response.mime;
    if (
      !Number.isSafeInteger(total) ||
      total < 0 ||
      total > limit ||
      total !== response.totalBytes ||
      mime !== response.mime ||
      response.bytes.length > Math.ceil(CHUNK / 3) * 4
    )
      throw new KodaError('blob.range_invalid');
    const bytes = checkedBytes(response.bytes, offset, total);
    chunks.push(bytes);
    offset += bytes.length;
    options.onProgress?.(offset, total);
  } while (offset < total);
  check(options.signal);
  return new Blob(chunks, { type: mime });
}
export function readBlob(layer: DataLayer, ref: BlobReference, options: ReadOptions = {}) {
  address(ref);
  return collect(layer, ref, options, Number.MAX_SAFE_INTEGER);
}
export async function resolveBlobUrl(
  layer: DataLayer,
  ref: BlobReference,
  options: ReadOptions = {},
): Promise<ObjectUrl> {
  check(options.signal);
  const url = address(ref);
  if (layer.target === 'desktop') return { url, revoke: () => {} };
  return layer.blobAccess.acquire(url, () => collect(layer, ref, options, LIMIT));
}

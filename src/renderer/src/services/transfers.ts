import { KodaError, toKodaError } from '@koda/contracts/errors';
import type { UploadRef } from '@koda/contracts/entities/uploads';
import { encodeBase64, sha256 } from './binary';
import type { DataLayer } from './data/data-layer';
import type { CommandPath, CommandValue, InputOf } from './procedures';

export {
  readBlob,
  resolveBlobUrl,
  parseBlobRef,
  dropBlobUrls,
  type BlobReference,
  type ObjectUrl,
} from './transfer-urls';

export interface TransferOptions {
  signal?: AbortSignal;
  onProgress?: (received: number, total: number) => void;
}
export interface UploadInput {
  name: string;
  bytes: Uint8Array;
  waveform?: number[];
}
export interface PendingUpload {
  run(): Promise<UploadRef>;
  cancel(): Promise<void>;
}
function run<P extends CommandPath>(layer: DataLayer, path: P, input: InputOf<P>) {
  return layer.runCommand(path, input) as Promise<CommandValue<P>>;
}
// The preload checks the active native drop synchronously. Never defer this through a query.
export function grantDroppedFiles(files: readonly File[]): Promise<string[]> {
  if (!window.koda?.grantDroppedFiles) return Promise.reject(new KodaError('upload.grant_invalid'));
  return window.koda.grantDroppedFiles(files);
}
export async function pickGrants(layer: DataLayer, input: InputOf<'app.pickGrants'>) {
  return (await run(layer, 'app.pickGrants', input)).grants;
}
export function uploadGrants(layer: DataLayer, grants: readonly string[]): Promise<UploadRef[]> {
  return grants.length
    ? run(layer, 'uploads.fromPaths', { grants: [...grants] })
    : Promise.resolve([]);
}

/**
 * One resumable upload. A failed run retains its last acknowledged offset.
 * Only the caller's explicit Retry starts another run. Cancel when the chip is removed.
 */
export function createUpload(
  layer: DataLayer,
  input: UploadInput,
  options: TransferOptions = {},
): PendingUpload {
  const { name, waveform } = input;
  if (input.bytes.length > 100_000_000) throw new KodaError('upload.too_large');
  const bytes = new Uint8Array(input.bytes);
  let active: Promise<UploadRef> | undefined;
  let part: CommandValue<'uploads.begin'> | undefined;
  let offset = 0;
  let cancelled = false;
  let committed: UploadRef | undefined;
  let digest: string | undefined;
  let commitKey = layer.newKey();
  const cancelListener = () => {
    void cancel().catch(() => {});
  };
  const done = () => options.signal?.removeEventListener('abort', cancelListener);
  options.signal?.addEventListener('abort', cancelListener, { once: true });
  function check() {
    if (cancelled || options.signal?.aborted)
      throw new DOMException('Upload cancelled', 'AbortError');
  }
  async function discard() {
    if (!part) return;
    const { uploadId } = part;
    part = undefined;
    offset = 0;
    commitKey = layer.newKey();
    await run(layer, 'uploads.cancel', { uploadId });
  }
  async function cancel() {
    cancelled = true;
    committed = undefined;
    done();
    await active?.catch(() => {});
    await discard();
  }
  async function append({ uploadId, chunkBytes }: CommandValue<'uploads.begin'>) {
    if (chunkBytes !== 1048576) throw new KodaError('upload.offset_mismatch');
    while (offset < bytes.length) {
      check();
      const data = bytes.subarray(offset, offset + chunkBytes);
      const { received } = await run(layer, 'uploads.append', {
        uploadId,
        offset,
        bytes: encodeBase64(data),
      });
      if (received !== offset + data.length) throw new KodaError('upload.offset_mismatch');
      offset = received;
      options.onProgress?.(received, bytes.length);
    }
  }
  async function attempt(retry: boolean): Promise<UploadRef> {
    check();
    digest ??= await sha256(bytes);
    check();
    part ??= await run(layer, 'uploads.begin', {
      name,
      size: bytes.length,
      sha256: digest,
      ...(waveform ? { meta: { waveform } } : {}),
    });
    try {
      await append(part);
      check();
      const ref = await run(layer, 'uploads.commit', {
        uploadId: part.uploadId,
        sha256: digest,
        idempotencyKey: commitKey,
      });
      check();
      committed = ref;
      done();
      return ref;
    } catch (error) {
      const code = toKodaError(error).code;
      if (
        retry &&
        ['upload.offset_mismatch', 'upload.expired', 'upload.not_found'].includes(code)
      ) {
        // A lost acknowledgement leaves the cursor ambiguous. Never guess that a block was written.
        await discard();
        return attempt(false);
      }
      throw error;
    }
  }
  return {
    cancel,
    run() {
      if (committed) return Promise.resolve(committed);
      active ??= attempt(!!part).finally(() => {
        active = undefined;
      });
      return active;
    },
  };
}

/** One-shot callers release unclaimed partial data on failure. */
export async function uploadBytes(layer: DataLayer, input: UploadInput, options?: TransferOptions) {
  const upload = createUpload(layer, input, options);
  try {
    return await upload.run();
  } catch (error) {
    await upload.cancel().catch(() => {});
    throw error;
  }
}

import type { BlockSource } from '../../artifacts';
import { sourceKind } from './render-check';
import { KodaError, isKodaError } from '../../kernel';
import type { GuardedFetch, MediaAllowlist } from '../../provider-net';
import type { Blobs } from '../../storage';
import type { Workspace } from '../../workspace';
import { imageMime, imageSize, type ImageSize } from './image-size';
import type { ToolCtx } from './spec';

/**
 * Where the images and files of a `render_block` come from (L08 §5.11, L03 §5.10):
 *
 * - **Remote** (`https`): fetched at tool time only for a host on `media_allowlist` and only in an
 *   untainted session, through the guard (`image-proxy`); stored as a blob and rendered from
 *   `koda-blob://`. Otherwise nothing is requested (`null`) and the URL stays for the placeholder.
 * - **Local**: a path in scope through `Workspace` (whose reads apply L09 §5.9; a path outside
 *   scope is refused), or an existing `blb_` image. Artifacts use the owner's current verified file.
 */

export interface StoredImage extends ImageSize {
  blobId: string;
}

export interface FileFacts {
  name: string;
  sizeBytes: number;
  mime: string;
  /** The bytes as they were, for a file up to the limit of an image. */
  blobId?: string;
}

export type ImageRequest = ToolCtx | { previewId: string; signal: AbortSignal | undefined };

export interface BlockMedia {
  remoteImage(url: string, ctx: ImageRequest): Promise<StoredImage | null>;
  localImage(source: string, ctx: ToolCtx): Promise<StoredImage>;
  file(source: string, ctx: ToolCtx): Promise<FileFacts>;
}

export interface BlockMediaDeps {
  artifact?(id: string, ctx: ToolCtx, limit?: number): Promise<BlockSource>;
  fileMarked?(path: string, hash: string): boolean;
  guarded: GuardedFetch;
  allowlist: MediaAllowlist;
  blobs: Pick<Blobs, 'put' | 'info' | 'resolve' | 'addRef'>;
  /** The run's workspace (its working root, L08 §5.10). */
  workspace: (ctx: ToolCtx) => Pick<Workspace, 'read'>;
  /**
   * A local source resolved as `read_file` resolves it (adv-m3 tools #19): against the working
   * root, through G's path step (scope, denylist). Absent in tests that pass absolute paths.
   */
  resolve?: (source: string, ctx: ToolCtx) => Promise<string>;
  /** A `blb_` source is shown only when a call of this session owns the blob (#19). */
  blobOfSession?: (blobId: string, sessionId: string, agentId: string) => boolean;
}

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** A larger file is only named: the message keeps no copy of it. */
const MAX_FILE_BYTES = MAX_IMAGE_BYTES;

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  html: 'text/html',
};

function mimeOfName(name: string): string {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

export function createBlockMedia(deps: BlockMediaDeps): BlockMedia {
  const owner = (ctx: ImageRequest) =>
    'previewId' in ctx
      ? { kind: 'link_preview' as const, id: ctx.previewId }
      : { kind: 'tool_result' as const, id: ctx.stepId };

  async function store(bytes: Uint8Array, ctx: ImageRequest): Promise<StoredImage> {
    const mime = imageMime(bytes);
    if (mime === null) throw new KodaError('tool.unsupported_content', { detail: 'not an image' });
    const { id } = await deps.blobs.put(bytes, owner(ctx), { mime });
    return { blobId: id, ...imageSize(bytes) };
  }

  /** A name can claim to be a picture. Only bytes that are one get the type of one. */
  async function keep(facts: FileFacts, bytes: Uint8Array, ctx: ToolCtx): Promise<FileFacts> {
    const claimed = facts.mime.startsWith('image/') ? 'application/octet-stream' : facts.mime;
    const mime = imageMime(bytes) ?? claimed;
    const { id } = await deps.blobs.put(bytes, owner(ctx), { mime });
    return { ...facts, blobId: id };
  }

  const local = (source: string, ctx: ToolCtx) =>
    deps.resolve ? deps.resolve(source, ctx) : Promise.resolve(source);

  async function remoteImage(url: string, ctx: ImageRequest): Promise<StoredImage | null> {
    // L09 §5.15 effect 6: no automatic remote image in a tainted session, allow-listed or not.
    if (('taint' in ctx && ctx.taint === 'tainted') || deps.allowlist.source(new URL(url)) === null)
      return null;
    try {
      const response = await deps.guarded.fetch('image-proxy', url, { signal: ctx.signal });
      if (response.status !== 200) return null;
      return await store(response.body, ctx);
    } catch (error) {
      // A refused hop or a failed fetch leaves the placeholder; aborts propagate.
      if (isKodaError(error)) return null;
      throw error;
    }
  }

  async function artifact(id: string, ctx: ToolCtx, limit?: number) {
    const source = await deps.artifact?.(id, ctx, limit).catch(() => undefined);
    ctx.signal.throwIfAborted();
    if (!source) throw new KodaError('tool.invalid_block');
    ctx.markSource?.(deps.fileMarked?.(source.path, source.hash) ? source.path : '', source.check);
    return source;
  }

  async function localImage(source: string, ctx: ToolCtx): Promise<StoredImage> {
    if (source.startsWith('blb_')) {
      if (!deps.blobOfSession?.(source, ctx.sessionId, ctx.agentId)) {
        throw new KodaError('tool.invalid_block', { detail: 'blob' });
      }
      const info = deps.blobs.info(source);
      if (
        info?.status !== 'ok' ||
        info.sizeBytes > MAX_IMAGE_BYTES ||
        !info.mime.startsWith('image/')
      )
        throw new KodaError('tool.invalid_block', { detail: 'blob' });
      const file = deps.blobs.resolve(source);
      if (!file || file.size !== info.sizeBytes)
        throw new KodaError('tool.invalid_block', { detail: 'blob' });
      return { blobId: source, width: 0, height: 0 };
    }
    if (sourceKind(source) === 'artifact') {
      const { bytes, mime } = await artifact(source, ctx, MAX_IMAGE_BYTES);
      if (!bytes || bytes.length > MAX_IMAGE_BYTES || imageMime(bytes) !== mime)
        throw new KodaError('tool.invalid_block');
      return store(bytes, ctx);
    }
    const file = await deps.workspace(ctx).read(await local(source, ctx));
    if (!file) throw new KodaError('tool.invalid_block', { detail: 'not found' });
    if (file.bytes.byteLength > MAX_IMAGE_BYTES) throw new KodaError('tool.invalid_block');
    if (deps.fileMarked?.(file.path, file.sha256)) ctx.markSource?.(file.path);
    return store(file.bytes, ctx);
  }

  async function file(source: string, ctx: ToolCtx): Promise<FileFacts> {
    if (sourceKind(source) === 'artifact') {
      const { name, sizeBytes, mime } = await artifact(source, ctx);
      const facts = { name, sizeBytes, mime };
      if (sizeBytes > MAX_FILE_BYTES) return facts;
      const { bytes } = await artifact(source, ctx, MAX_FILE_BYTES);
      return bytes ? keep(facts, bytes, ctx) : facts;
    }
    const found = await deps.workspace(ctx).read(await local(source, ctx));
    if (!found) throw new KodaError('tool.invalid_block', { detail: 'not found' });
    if (deps.fileMarked?.(found.path, found.sha256)) ctx.markSource?.(found.path);
    const name = baseName(source);
    const facts = { name, sizeBytes: found.bytes.byteLength, mime: mimeOfName(name) };
    return facts.sizeBytes > MAX_FILE_BYTES ? facts : keep(facts, found.bytes, ctx);
  }

  return { remoteImage, localImage, file };
}

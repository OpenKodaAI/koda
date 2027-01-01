import { BlobIdSchema } from '@koda/contracts/entities/storage';
import type { Db } from '../../db';
import { KodaError } from '../../kernel';
import { readZipBytes, type Blobs } from '../../storage';
import {
  visibleToolImages,
  PICTURE_TOOLS,
  FILE_BYTES,
  MODEL_IMAGE_BYTES,
  OFFICE_ARCHIVE_LIMITS,
  officeMime,
  officeType,
  type MediaWorker,
} from '../../uploads';
import { rulesOf, sha256Hex, type WorkspaceStat } from '../../workspace';
import type { ToolCtx } from '../registry/spec';
import { imageMime, imageSize } from '../ui/image-size';
import { assertEntry, looksBinary, tooLarge } from './common';

export interface FileMedia {
  db: Db;
  blobs: Pick<Blobs, 'put'>;
  media: Pick<MediaWorker, 'probe' | 'image' | 'pdf' | 'markdown'>;
  readBlob(id: string, limit: number): Promise<Uint8Array>;
}

export interface ToolImageRequest {
  stepId: string;
  runId: string;
  sessionId: string;
  modelId: string;
  signal?: AbortSignal;
}

function check(signal?: AbortSignal) {
  if (signal?.aborted) throw new KodaError('rpc.cancelled');
}

function visible(db: Db, input: ToolImageRequest) {
  check(input.signal);
  const id = db.conn
    .prepare(
      `
    select b.id from (${visibleToolImages}) i
      join blobs b on b.id=i.blob_id
      join runs current on current.session_id=i.session_id and current.agent_id=i.agent_id
    where current.id=? and i.step_id=? and i.session_id=? and i.ord=0
      and b.status='ok' and b.size_bytes<=? limit 1`,
    )
    .pluck()
    .get(input.runId, input.stepId, input.sessionId, MODEL_IMAGE_BYTES);
  return BlobIdSchema.safeParse(id).data;
}

export async function imageForStep(owner: FileMedia, input: ToolImageRequest) {
  const id = visible(owner.db, input);
  if (!id) return;
  const image = await owner.readBlob(id, MODEL_IMAGE_BYTES).catch(() => undefined);
  if (
    visible(owner.db, input) !== id ||
    !image ||
    image.length > MODEL_IMAGE_BYTES ||
    'blb_' + sha256Hex(image) !== id
  )
    return;
  const mediaType = imageMime(image);
  if (mediaType !== 'image/jpeg' && mediaType !== 'image/png') return;
  const size = imageSize(image);
  if (!size.width || !size.height) return;
  return { image, mediaType, ...size };
}

function unsupported(path: string): never {
  throw new KodaError('tool.binary_file', { params: { path } });
}

export function needsConversion(header: Uint8Array) {
  if (looksBinary(header)) return true;
  const prefix = new TextDecoder().decode(header.subarray(0, 1024));
  return prefix.startsWith('%PDF-') || /^\s*(?:<\?xml[^>]*>\s*)?<svg(?:\s|>)/i.test(prefix);
}

async function snapshot(ctx: ToolCtx, path: string, stat: WorkspaceStat, head: Uint8Array) {
  if (stat.size > FILE_BYTES) throw tooLarge(path);
  if (head.length > stat.size) throw new KodaError('tool.stale_file');
  const bytes = new Uint8Array(stat.size);
  bytes.set(head);
  for (let at = head.length; at < stat.size;) {
    check(ctx.signal);
    const part = await ctx.scope.workspace.readFile(path, { offset: at, length: head.length });
    if (!part.length || at + part.length > stat.size) throw new KodaError('tool.stale_file');
    bytes.set(part, at);
    at += part.length;
  }
  await assertEntry(ctx, { path, stat });
  return bytes;
}

async function document(owner: FileMedia, bytes: Uint8Array, mime: string, signal: AbortSignal) {
  if (mime === 'application/pdf')
    return { mime, content: await owner.media.pdf(bytes, undefined, signal) };
  if (mime.startsWith('image/'))
    return { mime, content: '', raster: await owner.media.image(bytes, 'model-image', signal) };
  if (mime !== 'application/zip') return;
  const files = await readZipBytes(bytes, signal, OFFICE_ARCHIVE_LIMITS);
  const type = officeMime(files);
  if (!type) return;
  const format = type === officeType('docx') ? 'docx' : 'office';
  return { mime: type, content: await owner.media.markdown(bytes, format, signal) };
}

type Raster = Awaited<ReturnType<MediaWorker['image']>>;
/** The picture of a running call, which the model gets with its result. */
export async function bindImage(
  owner: Pick<FileMedia, 'blobs'>,
  ctx: Pick<ToolCtx, 'stepId' | 'sessionId' | 'runId' | 'agentId' | 'signal'>,
  raster: Pick<Raster, 'data' | 'mime'>,
) {
  await owner.blobs.put(
    raster.data,
    { kind: 'tool_result', id: ctx.stepId },
    {
      mime: raster.mime,
      maxBytes: MODEL_IMAGE_BYTES,
      bind(tx, blobId) {
        check(ctx.signal);
        const valid = tx.conn
          .prepare(
            `select 1 from tool_calls where step_id=? and session_id=? and run_id=? and agent_id=? and tool_name in ${PICTURE_TOOLS} and status='running'`,
          )
          .get(ctx.stepId, ctx.sessionId, ctx.runId, ctx.agentId);
        if (!valid) throw new KodaError('blob.forbidden');
        tx.conn
          .prepare('insert into tool_result_images(step_id,ord,blob_id) values(?,0,?)')
          .run(ctx.stepId, blobId);
      },
    },
  );
}

export async function convertedFile(
  owner: FileMedia | undefined,
  ctx: ToolCtx,
  real: string,
  stat: WorkspaceStat,
  head: Uint8Array,
) {
  if (!owner) unsupported(real);
  const probe = await owner.media.probe(
    head.subarray(0, 8193),
    rulesOf(real).basename(real),
    ctx.signal,
  );
  const supported =
    probe.mime === 'application/pdf' ||
    probe.mime === 'application/zip' ||
    probe.mime.startsWith('image/');
  if (probe.flags.executable || !supported) unsupported(real);
  const bytes = await snapshot(ctx, real, stat, head);
  const converted = await document(owner, bytes, probe.mime, ctx.signal).catch(() => {
    check(ctx.signal);
    return unsupported(real);
  });
  if (!converted) unsupported(real);
  check(ctx.signal);
  await assertEntry(ctx, { path: real, stat });
  if (converted.raster) await bindImage(owner, ctx, converted.raster);
  return { content: converted.content, mime: converted.mime, sha256: sha256Hex(bytes) };
}

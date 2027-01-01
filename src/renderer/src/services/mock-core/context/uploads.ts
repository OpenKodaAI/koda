import type { UploadRef } from '@koda/contracts/entities/uploads';
import { audioWave } from '../../audio-wave';
import { encodeBase64, decodeBase64, sha256 } from '../../binary';
import { fail, result } from '../kernel';
import type { MockContext } from '../handlers/types';
import { CHUNK, type MockFiles } from './files';
import type { ContextHandlers } from './types';

const signatures: [number[], string][] = [
  [[137, 80, 78, 71, 13, 10, 26, 10], 'image/png'],
  [[255, 216, 255], 'image/jpeg'],
  [[71, 73, 70, 56], 'image/gif'],
  [[37, 80, 68, 70, 45], 'application/pdf'],
  [[80, 75, 3, 4], 'application/zip'],
  [[79, 103, 103, 83], 'audio/ogg'],
  [[26, 69, 223, 163], 'audio/webm'],
  [[73, 68, 51], 'audio/mpeg'],
  [[77, 90], 'application/x-msdownload'],
];
const known = new Map(
  Object.entries({
    png: 'image/png',
    gif: 'image/gif',
    jpeg: 'image/jpeg',
    jpg: 'image/jpeg',
    webp: 'image/webp',
    pdf: 'application/pdf',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    html: 'text/html',
    md: 'text/markdown',
    csv: 'text/csv',
    txt: 'text/plain',
    json: 'application/json',
  }),
);
function signature(bytes: Uint8Array) {
  const sample = bytes.subarray(0, 8192);
  let mime = signatures.find(([prefix]) => prefix.every((byte, i) => sample[i] === byte))?.[1];
  if (!mime) {
    const riff = new TextDecoder().decode(bytes.subarray(0, 12));
    if (riff.startsWith('RIFF') && riff.endsWith('WAVE')) mime = 'audio/wav';
    if (riff.startsWith('RIFF') && riff.endsWith('WEBP')) mime = 'image/webp';
  }
  return mime;
}
function text(sample: Uint8Array, expected?: string) {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(sample);
    if (!sample.includes(0))
      return expected?.startsWith('text/') || expected === 'application/json'
        ? expected
        : 'text/plain';
  } catch {
    // Binary data does not become text through a filename.
  }
  return 'application/octet-stream';
}
export function sniff(bytes: Uint8Array, name: string) {
  const sample = bytes.subarray(0, 8192);
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  const expected = known.get(ext);
  const mime = signature(sample) ?? text(sample, expected);
  const executable = (sample[0] === 35 && sample[1] === 33) || mime === 'application/x-msdownload';
  return {
    mime,
    flags: {
      ...(executable ? { executable: true } : {}),
      ...(expected && expected !== mime ? { extension_mismatch: true } : {}),
    },
  };
}

// Canonical PCM fixtures expose their duration directly. Compressed media
// stays unavailable without the Core's media worker.
function waveDuration(bytes: Uint8Array) {
  if (bytes.length <= 44) return undefined;
  const tag = (offset: number) => new TextDecoder().decode(bytes.subarray(offset, offset + 4));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (offset: number) => view.getUint32(offset, true);
  const u16 = (offset: number) => view.getUint16(offset, true);
  if (
    u32(4) !== bytes.length - 8 ||
    tag(12) !== 'fmt ' ||
    u32(16) !== 16 ||
    u16(20) !== 1 ||
    tag(36) !== 'data' ||
    u32(40) !== bytes.length - 44
  )
    return undefined;
  return pcmDuration(view);
}
function pcmDuration(view: DataView) {
  const u32 = (offset: number) => view.getUint32(offset, true);
  const u16 = (offset: number) => view.getUint16(offset, true);
  const channels = u16(22),
    rate = u32(24),
    stride = u16(32);
  if (
    !channels ||
    !rate ||
    !stride ||
    stride * 8 !== channels * u16(34) ||
    u32(28) !== rate * stride ||
    u32(40) % stride
  )
    return undefined;
  return Math.round((u32(40) * 1000) / u32(28));
}

async function finish(files: MockFiles, id: string, expected?: string) {
  const row = files.transfer(id);
  if (row.ref) fail('upload.expired');
  if (row.size !== row.received) fail('upload.offset_mismatch');
  const bytes = new Uint8Array(row.size);
  let offset = 0;
  for (const part of row.parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  const hash = await sha256(bytes);
  if (files.transfer(id).ref) fail('upload.expired');
  if ((expected && expected !== hash) || (row.sha256 && row.sha256 !== hash)) {
    files.cancel(id);
    fail('upload.hash_mismatch');
  }
  const { name } = row;
  const ref: UploadRef = {
    uploadId: row.id,
    blobId: 'blb_' + hash,
    name,
    sizeBytes: bytes.length,
    ...sniff(bytes, name),
  };
  if (ref.mime === 'audio/wav') ref.durationMs = waveDuration(bytes);
  pngSize(files, id, ref, bytes);
  if (ref.mime.startsWith('audio/')) {
    const recorded = files.recordingDurations.get(ref.blobId);
    const decoded = recorded ? undefined : await audioWave(bytes);
    if (decoded) row.waveform ??= decoded.waveform;
    const durationMs = recorded ?? decoded?.durationMs;
    if (durationMs) ref.durationMs = durationMs;
  }
  return files.complete(id, ref, bytes);
}
function pngSize(files: MockFiles, id: string, ref: UploadRef, bytes: Uint8Array) {
  if (ref.mime === 'image/png') {
    if (bytes.length < 33) {
      files.cancel(id);
      fail('upload.image_too_large');
    }
    const view = new DataView(bytes.buffer);
    ref.width = view.getUint32(16);
    ref.height = view.getUint32(20);
    if (!ref.width || !ref.height || ref.width * ref.height > 50_000_000) {
      files.cancel(id);
      fail('upload.image_too_large');
    }
  }
}
export async function stageFile(files: MockFiles, name: string, bytes: Uint8Array) {
  const id = files.begin(name, bytes.length);
  try {
    for (let offset = 0; offset < bytes.length; offset += CHUNK)
      files.append(id, offset, bytes.subarray(offset, offset + CHUNK));
    return await finish(files, id);
  } catch (reason) {
    files.cancel(id);
    throw reason;
  }
}
function fileGrant(token: string, ctx: MockContext) {
  try {
    const selection = ctx.state.files.take(token, ctx.clientId);
    if ('bytes' in selection) return selection;
  } catch {
    // The upload API maps every path rejection to its own public error.
  }
  return fail('upload.grant_invalid');
}
function visible(files: MockFiles, id: string, derivative?: string) {
  const blob = files.blob(id);
  if (derivative && !blob.mime.startsWith('image/')) fail('blob.not_found');
  return blob;
}

export const uploadHandlers = {
  'app.pickGrants': ({ kind, multiple }, ctx) =>
    result({ grants: ctx.state.files.pick(ctx.clientId, kind, multiple) }, ctx.kernel.head),
  'uploads.begin': ({ name, size, sha256, meta }, { state, kernel }) =>
    result(
      { uploadId: state.files.begin(name, size, sha256, meta?.waveform), chunkBytes: CHUNK },
      kernel.head,
    ),
  'uploads.append': ({ uploadId, offset, bytes }, { state, kernel }) =>
    result({ received: state.files.append(uploadId, offset, decodeBase64(bytes)) }, kernel.head),
  'uploads.commit': async ({ uploadId, sha256 }, { state, kernel }) =>
    result(await finish(state.files, uploadId, sha256), kernel.head),
  'uploads.cancel': ({ uploadId }, { state, kernel }) => {
    state.files.cancel(uploadId);
    return result({ ok: true }, kernel.head);
  },
  'uploads.fromPaths': async ({ grants }, ctx) => {
    const ids: string[] = [];
    const results: UploadRef[] = [];
    const { files } = ctx.state;
    try {
      for (const grant of grants) {
        const { name, bytes } = fileGrant(grant, ctx);
        const receipt = await stageFile(files, name, bytes);
        ids.push(receipt.uploadId);
        results.push(receipt);
      }
      return result(results, ctx.kernel.head);
    } catch (error) {
      for (const id of ids) files.cancel(id);
      throw error;
    }
  },
  'blobs.url': ({ blobId, derivative }, { state }) => {
    visible(state.files, blobId, derivative);
    return { url: 'koda-blob://' + blobId + (derivative ? '?d=' + derivative : '') };
  },
  'blobs.read': ({ blobId, offset, length, derivative }, { state, sim, clientId }) => {
    const app = derivative ? undefined : sim.runs.apps.blob(blobId, clientId);
    const { bytes, mime } = app ?? visible(state.files, blobId, derivative);
    if (
      length < 1 ||
      length > 262_144 ||
      offset < 0 ||
      (offset >= bytes.length && (offset !== 0 || bytes.length > 0))
    )
      fail('blob.range_invalid');
    return {
      bytes: encodeBase64(bytes.subarray(offset, offset + length)),
      mime,
      totalBytes: bytes.length,
    };
  },
  'profile.setAvatar': ({ uploadId }, { state, kernel }) => {
    const file = state.files.receipt(uploadId);
    if (!file.mime.startsWith('image/')) fail('profile.avatar_invalid');
    state.files.release('avatar');
    state.files.claim(uploadId, 'avatar');
    state.profile = { ...state.profile, avatarUrl: 'koda-blob://' + file.blobId };
    return result(state.profile, kernel.change('profile', state.profile.id));
  },
} satisfies ContextHandlers;

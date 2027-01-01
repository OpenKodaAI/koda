import type { Wave } from './media-schema.ts';

function chunk(bytes: Buffer, kind: string) {
  for (let at = 12; at + 8 <= bytes.length;) {
    const length = bytes.readUInt32LE(at + 4);
    const end = at + 8 + length;
    if (end > bytes.length) throw new Error();
    if (bytes.toString('latin1', at, at + 4) === kind) return bytes.subarray(at + 8, end);
    at = end + (length % 2);
  }
  throw new Error();
}

function pcmFormat(bytes: Buffer) {
  if (
    bytes.toString('ascii', 0, 4) !== 'RIFF' ||
    bytes.toString('ascii', 8, 12) !== 'WAVE' ||
    bytes.readUInt32LE(4) !== bytes.length - 8
  )
    throw new Error();
  const format = chunk(bytes, 'fmt ');
  const channels = format.readUInt16LE(2);
  const rate = format.readUInt32LE(4);
  const width = format.readUInt16LE(14) / 8;
  const stride = width * channels;
  if (
    format.readUInt16LE(0) !== 1 ||
    channels < 1 ||
    channels > 32 ||
    rate < 1 ||
    rate > 384000 ||
    ![1, 2, 3, 4].includes(width) ||
    stride !== format.readUInt16LE(12) ||
    rate * stride !== format.readUInt32LE(8)
  )
    throw new Error();
  return { rate, width, stride };
}

export function pcmWaveform(input: Uint8Array): Wave {
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const { rate, width, stride } = pcmFormat(bytes);
  const data = chunk(bytes, 'data');
  if (!data.length || data.length % stride) throw new Error();
  const waveform = Array<number>(64).fill(0);
  for (let at = 0; at < data.length; at += width) {
    const sample = width === 1 ? data.readUInt8(at) - 128 : data.readIntLE(at, width);
    const peak = Math.abs(sample) / 2 ** (width * 8 - 1);
    const index = Math.floor(((Math.floor(at / stride) * stride) / data.length) * waveform.length);
    waveform[index] = Math.max(waveform[index] ?? 0, peak);
  }
  return { waveform, durationMs: Math.round((1000 * data.length) / stride / rate) };
}

export async function audioMetadata(bytes: Uint8Array, mime: string) {
  if (mime === 'audio/wav') {
    try {
      return pcmWaveform(bytes);
    } catch {
      /* A compressed WAV may still expose valid duration metadata. */
    }
  }
  const { parseBuffer, TrackType } = await import('music-metadata');
  const { format } = await parseBuffer(bytes, mime, { duration: true, skipCovers: true });
  // Both microphone recordings and WebM video use the same EBML header.
  const onlySound =
    mime === 'video/webm' &&
    format.trackInfo.length > 0 &&
    format.trackInfo.every((track) => track.type === TrackType.audio);
  const type = onlySound ? { mime: 'audio/webm' } : {};
  const duration = format.duration;
  if (!duration || !Number.isFinite(duration) || duration <= 0) return type;
  const durationMs = Math.round(duration * 1000);
  return { ...type, durationMs };
}

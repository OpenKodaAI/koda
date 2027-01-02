import { createHash } from 'node:crypto';
import { vi } from 'vitest';
import { createKernelMeta } from '../db';
import { createLocalSpeech } from '.';
import { speechUrl, type SpeechFile } from './model';
import type { PartDownload, SpeechDeps, SpeechEngine } from './ports';
import { RATE } from './protocol';

export const desktop = { principal: 'local-desktop' as const, clientId: 'desk' };
export const PART = 8 * 1024 * 1024;

/** A recording as the clients send it: `seconds` of a tone, or of silence with a level of 0. */
export function wav(seconds: number, level = 0.2): Uint8Array {
  const samples = Math.round(seconds * RATE);
  const out = Buffer.alloc(44 + samples * 2);
  out.write('RIFF', 0, 'latin1');
  out.writeUInt32LE(36 + samples * 2, 4);
  out.write('WAVEfmt ', 8, 'latin1');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(RATE, 24);
  out.writeUInt32LE(RATE * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'latin1');
  out.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i += 1)
    out.writeInt16LE(Math.round(Math.sin(i / 5) * level * 32_000), 44 + i * 2);
  return new Uint8Array(out);
}

/** Two small files and one that needs two requests. */
export function modelFixture() {
  const content = new Map<string, Uint8Array>([
    ['config.json', Buffer.from('{}')],
    ['onnx/encoder.onnx', new Uint8Array(PART + 5).fill(7)],
    ['onnx/decoder.onnx', new Uint8Array(3).fill(9)],
  ]);
  const files: SpeechFile[] = [...content].map(([name, data]) => ({
    name,
    bytes: data.byteLength,
    sha256: createHash('sha256').update(data).digest('hex'),
  }));
  const part = vi.fn<PartDownload>(async (url, { from, to }) => {
    const file = files.find((one) => speechUrl(one) === url);
    const data = file && content.get(file.name);
    if (!data) throw new Error('unknown file');
    return data.slice(from, to);
  });
  return { files, part };
}

type Fixture = Pick<SpeechDeps, 'db' | 'feed' | 'clock'>;
export function speechFixture(t: Fixture, cacheDir: string, supported = true) {
  const { files, part } = modelFixture();
  const engine = {
    transcribe: vi.fn<SpeechEngine['transcribe']>(async () => 'Olá, Koda.'),
    release: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
  const open = () =>
    createLocalSpeech({
      db: t.db,
      feed: t.feed,
      meta: createKernelMeta(t),
      clock: t.clock,
      logger: { warn: vi.fn() },
      cacheDir,
      files,
      supported,
      part,
      engine,
    });
  return { files, part, engine, open, speech: open() };
}

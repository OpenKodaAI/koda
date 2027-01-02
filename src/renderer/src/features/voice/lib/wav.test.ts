import { afterEach, expect, it, vi } from 'vitest';
import { encodeWav, toWav } from './wav';

afterEach(() => vi.unstubAllGlobals());

const text = (bytes: Uint8Array, at: number) => String.fromCharCode(...bytes.slice(at, at + 4));

it('L14 §5.5.1: writes 16 kHz mono WAV with 16 bits, and cuts what is too loud', () => {
  const bytes = encodeWav(new Float32Array([0, 1, -1, 2]));
  const view = new DataView(bytes.buffer);
  expect([text(bytes, 0), text(bytes, 8), text(bytes, 36)]).toEqual(['RIFF', 'WAVE', 'data']);
  expect(view.getUint32(4, true)).toBe(bytes.length - 8);
  expect(view.getUint16(22, true)).toBe(1);
  expect(view.getUint32(24, true)).toBe(16_000);
  expect(view.getUint16(34, true)).toBe(16);
  expect(view.getUint32(40, true)).toBe(8);
  expect([0, 1, 2, 3].map((i) => view.getInt16(44 + i * 2, true))).toEqual([
    0, 32_767, -32_767, 32_767,
  ]);
});

it('decodes a recording at the rate of the model and joins its channels', async () => {
  const channels = [new Float32Array([1, 0.5]), new Float32Array([0, 0.5])];
  const decode = vi.fn(async () => ({
    numberOfChannels: 2,
    length: 2,
    getChannelData: (i: number) => channels[i],
  }));
  const made = vi.fn();
  class Context {
    constructor(...args: number[]) {
      made(...args);
    }
    decodeAudioData = decode;
  }
  vi.stubGlobal('OfflineAudioContext', Context);
  const recording = new Uint8Array([1, 2, 3]);
  const view = new DataView((await toWav(recording)).buffer);
  expect(made).toHaveBeenCalledWith(1, 1, 16_000);
  expect(decode).toHaveBeenCalledOnce();
  expect([view.getInt16(44, true), view.getInt16(46, true)]).toEqual([16_384, 16_384]);
  // The decoder took a copy: a second try reads the same bytes.
  expect(recording).toEqual(new Uint8Array([1, 2, 3]));
});

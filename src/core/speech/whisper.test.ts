import { describe, expect, it } from 'vitest';
import { wav } from './testing';
import { holdsSound, samplesOf } from './wav';
import { allowedNext, keepOnly } from './whisper';

describe('L14 §5.5.1: what the model gets', () => {
  it('reads the samples of a recording, also behind another chunk', () => {
    const file = wav(0.5);
    const samples = samplesOf(file);
    expect(samples).toHaveLength(8000);
    expect(samples[10]).toBeCloseTo(Math.sin(2) * 0.2 * (32_000 / 32_768), 3);
    const extra = Buffer.from([...Buffer.from('LIST'), 3, 0, 0, 0, 1, 2, 3, 0]);
    const longer = Buffer.concat([file.subarray(0, 36), extra, file.subarray(36)]);
    expect(samplesOf(longer)).toEqual(samples);
  });

  it('refuses another format and a file that is cut', () => {
    const stereo = wav(0.1);
    stereo[22] = 2;
    const fast = wav(0.1);
    new DataView(fast.buffer).setUint32(24, 48_000, true);
    for (const bytes of [stereo, fast, wav(0.1).subarray(0, 60), new Uint8Array(50)])
      expect(() => samplesOf(bytes)).toThrow();
  });

  it('knows a recording of nothing, for which the model would invent words', () => {
    expect(holdsSound(samplesOf(wav(2, 0)))).toBe(false);
    expect(holdsSound(samplesOf(wav(2, 0.001)))).toBe(false);
    expect(holdsSound(samplesOf(wav(2, 0.02)))).toBe(true);
  });
});

describe('L14 §5.5.1: the language of a recording', () => {
  const prompt = {
    decoder_start_token_id: 1,
    no_timestamps_token_id: 9,
    lang_to_id: { '<|en|>': 2, '<|pt|>': 3, '<|gl|>': 4 },
    task_to_id: { transcribe: 8 },
  };
  it('is found among the languages that Koda offers, or is the one a person chose', () => {
    expect(allowedNext(prompt, 1)?.sort()).toEqual([2, 3]);
    expect(allowedNext(prompt, 1, 'pt')).toEqual([3]);
    expect([allowedNext(prompt, 2), allowedNext(prompt, 3)]).toEqual([[8], [9]]);
    expect(allowedNext(prompt, 4)).toBeNull();
  });
  it('leaves the model only these to choose from', () => {
    const scores = Float32Array.from([5, 1, 2, 3, 9]);
    keepOnly(scores, [2, 3]);
    expect([...scores]).toEqual([-Infinity, -Infinity, 2, 3, -Infinity]);
    const suppressed = Float32Array.from([5, -Infinity]);
    keepOnly(suppressed, [1]);
    expect([...suppressed]).toEqual([-Infinity, 0]);
  });
});

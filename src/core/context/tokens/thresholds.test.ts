import { describe, expect, it } from 'vitest';
import { bufferTokensFor, compactionThreshold, limitTokensOf, outputReserveOf } from './thresholds';

const limitOf = (contextWindow: number, maxOutput: number, maxInput?: number) => ({
  profile: { contextWindow, maxOutput, ...(maxInput === undefined ? {} : { maxInput }) },
  agentMaxOutputTokens: null,
});

describe('thresholds (L07 §5.4)', () => {
  it('L07 AC 7: bufferTokens and the threshold match §5.4 for 1,000,000, 200,000 and 32,000-token windows', () => {
    const cases = [
      { window: 1_000_000, buffer: 44_000, threshold: 956_000 },
      { window: 200_000, buffer: 28_000, threshold: 172_000 },
      { window: 32_000, buffer: 8_000, threshold: 24_000 },
    ];
    for (const c of cases) {
      const limit = limitOf(c.window, 64_000);
      const limitTokens = limitTokensOf(limit);
      const buffer = bufferTokensFor(limitTokens, outputReserveOf(limit));
      expect(buffer).toBe(c.buffer);
      expect(compactionThreshold(limitTokens, buffer, 'auto')).toBe(c.threshold);
    }
  });

  it('L07 AC 7: fixed shares round the window and off has no threshold', () => {
    expect(compactionThreshold(200_000, 28_000, 0.75)).toBe(150_000);
    expect(compactionThreshold(200_000, 28_000, 0.5)).toBe(100_000);
    expect(compactionThreshold(200_000, 28_000, 'off')).toBeNull();
  });

  it('limitTokens is maxInput when the profile states it, else the context window', () => {
    expect(limitTokensOf(limitOf(400_000, 128_000, 272_000))).toBe(272_000);
    expect(limitTokensOf(limitOf(400_000, 128_000))).toBe(400_000);
  });

  it('the output reserve is the smaller of the profile maxOutput and the agent setting (default 16,000)', () => {
    expect(outputReserveOf(limitOf(200_000, 8_000))).toBe(8_000);
    expect(outputReserveOf(limitOf(200_000, 64_000))).toBe(16_000);
    expect(
      outputReserveOf({
        profile: { contextWindow: 200_000, maxOutput: 64_000 },
        agentMaxOutputTokens: 32_000,
      }),
    ).toBe(32_000);
  });
});

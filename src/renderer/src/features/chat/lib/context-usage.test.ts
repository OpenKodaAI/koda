import type { ContextUsage } from '@/domain';
import {
  compactThreshold,
  contextState,
  formatPercentShare,
  formatTokenCount,
  largestRemainder,
  segmentWidths,
  summarizeContext,
} from './context-usage';

const sample: ContextUsage = {
  limitTokens: 400_000,
  autoCompactAt: 'auto',
  bufferTokens: 33_000,
  categories: [
    { id: 'messages', tokens: 116_600 },
    { id: 'integrations', tokens: 57_300 },
    { id: 'tools', tokens: 21_300 },
    { id: 'instructions', tokens: 11_200 },
    { id: 'skills', tokens: 10_000 },
    { id: 'system', tokens: 7_600 },
    { id: 'subagents', tokens: 153 },
  ],
};

const sum = (values: number[]) => Math.round(values.reduce((a, b) => a + b, 0) * 10) / 10;

describe('largestRemainder', () => {
  it('sums to exactly 100', () => {
    expect(sum(largestRemainder([1, 1, 1]))).toBe(100);
    expect(largestRemainder([1, 1, 1])).toEqual([33.4, 33.3, 33.3]);
    expect(sum(largestRemainder([116_600, 57_300, 21_300, 153, 33_000, 171_647]))).toBe(100);
  });

  it('keeps zeros and handles an empty total', () => {
    expect(largestRemainder([0, 5, 0])).toEqual([0, 100, 0]);
    expect(largestRemainder([0, 0])).toEqual([0, 0]);
  });
});

describe('segmentWidths', () => {
  it('gives tiny segments a minimum and keeps the total at 1', () => {
    const widths = segmentWidths([1_000, 1, 0], 0.01);
    expect(widths[1]).toBe(0.01);
    expect(widths[2]).toBe(0);
    expect(widths.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
  });

  it('leaves proportions alone when nothing is too small', () => {
    expect(segmentWidths([1, 3])).toEqual([0.25, 0.75]);
  });
});

describe('compactThreshold', () => {
  it('resolves auto, a share and off', () => {
    expect(compactThreshold(sample)).toBe(367_000);
    expect(compactThreshold({ ...sample, autoCompactAt: 0.75 })).toBe(300_000);
    expect(compactThreshold({ ...sample, autoCompactAt: 'off' })).toBeNull();
  });
});

describe('contextState', () => {
  it('uses 80% and 95% thresholds', () => {
    expect(contextState(0.79)).toBe('normal');
    expect(contextState(0.8)).toBe('warning');
    expect(contextState(0.95)).toBe('critical');
  });
});

describe('summarizeContext', () => {
  it('splits the window into categories, buffer and free space', () => {
    const summary = summarizeContext(sample);
    expect(summary.used).toBe(224_153);
    expect(summary.usedPercent).toBe(56);
    expect(summary.buffer).toBe(33_000);
    expect(summary.free).toBe(400_000 - 224_153 - 33_000);
    expect(summary.rows[0]!.id).toBe('messages');
    expect(summary.rows[0]!.percent).toBe(29.2);
    const all = [...summary.rows.map((r) => r.percent), summary.bufferPercent, summary.freePercent];
    expect(sum(all)).toBe(100);
    expect(summary.segments.at(-1)!.id).toBe('buffer');
    expect(summary.segments.at(-2)!.id).toBe('free');
    expect(summary.segments.reduce((a, s) => a + s.width, 0)).toBeCloseTo(1, 10);
  });

  it('drops the buffer when auto-compact is off and caps at a full window', () => {
    const full = summarizeContext({
      ...sample,
      autoCompactAt: 'off',
      categories: [{ id: 'messages', tokens: 399_000 }],
    });
    expect(full.buffer).toBe(0);
    expect(full.state).toBe('critical');
    expect(full.usedPercent).toBe(99);
    const over = summarizeContext({ ...sample, categories: [{ id: 'messages', tokens: 500_000 }] });
    expect(over.ratio).toBe(1);
    expect(over.usedPercent).toBe(100);
    expect(over.free).toBe(0);
  });

  it('shrinks the buffer once usage passes the compaction point', () => {
    const summary = summarizeContext({
      ...sample,
      autoCompactAt: 0.5,
      categories: [{ id: 'messages', tokens: 300_000 }],
    });
    expect(summary.buffer).toBe(100_000);
    expect(summary.free).toBe(0);
  });
});

describe('formatting', () => {
  it('formats token counts compactly', () => {
    expect(formatTokenCount(153)).toBe('153');
    expect(formatTokenCount(10_000)).toBe('10K');
    expect(formatTokenCount(224_153)).toBe('224.2K');
    expect(formatTokenCount(999_960)).toBe('1M');
    expect(formatTokenCount(1_250_000)).toBe('1.25M');
    expect(formatTokenCount(116_600, 'pt-BR')).toBe('116,6K');
  });

  it('formats shares with one decimal', () => {
    expect(formatPercentShare(29.2)).toBe('29.2%');
    expect(formatPercentShare(0)).toBe('0.0%');
  });
});

it('uses the reported total when a runtime supplies no category breakdown', () => {
  expect(summarizeContext({ ...sample, usedTokens: 70000, categories: [] })).toMatchObject({
    used: 70000,
    rows: [],
  });
});

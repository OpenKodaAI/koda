import { it, expect, vi } from 'vitest';
import { KodaError } from '../../kernel';
import { testKernel } from '../../kernel/testing';
import type { OneShotInput } from '../../provider-net';
import { o200kCount } from '../tokens/tokenizer';
import { summarise, summaryLimit, validSummary, headings, summaryInputTokens } from './summary';

const valid = (focus = false) =>
  [...headings, ...(focus ? ['Focus'] : [])].map((h) => '## ' + h + '\nComplete.').join('\n');
function setup() {
  const k = testKernel();
  const oneShot = vi.fn(async (_input: OneShotInput) => ({
    text: valid(),
    usage: null,
    latencyMs: 1,
  }));
  const model = {
    id: 'prior',
    limit: 1000000,
    buffer: 44000,
    efforts: ['high', 'minimal'] as const,
  };
  const args = {
    net: { oneShot },
    clock: k.clock,
    model,
    attribution: { sessionId: 'session' },
    signal: new AbortController().signal,
    previous: 'fact only present in first summary',
    range: 'work done\n'.repeat(100),
    redact: (text: string) => text,
  };
  return { k, args, oneShot };
}
it('L07 AC 11, L07 AC 12, L07 AC 24: enforces ordered headings, split retry, bounded output and session attribution', async () => {
  const { args, oneShot } = setup();
  expect([0, 25000, 150000].map(summaryLimit)).toEqual([1000, 2000, 8000]);
  expect(validSummary(valid(true), false)).toBe(false);
  expect(validSummary(valid(), true)).toBe(false);
  expect(validSummary(valid().replace('Goal', 'Identifiers'), false)).toBe(false);
  oneShot.mockResolvedValueOnce({ text: '## Goal\nalone', usage: null, latencyMs: 1 });
  const result = await summarise(args);
  expect(result.text).toBe(valid());
  expect(oneShot).toHaveBeenCalledTimes(4);
  for (const [call] of oneShot.mock.calls) {
    expect(call).toMatchObject({
      effort: 'minimal',
      modelId: 'prior',
      maxOutputTokens: 1000,
      purpose: 'compaction',
      attribution: args.attribution,
    });
    expect(call).not.toHaveProperty('tools');
  }
  expect(oneShot.mock.calls[0]![0].prompt.startsWith(args.previous)).toBe(true);
});
it('L07 AC 27: attempts the original model first, then bounds every map and reduce call by the destination window', async () => {
  const { args, oneShot } = setup();
  oneShot.mockRejectedValueOnce(new Error());
  const next = { ...args.model, id: 'next', limit: 200000, buffer: 28000 };
  const result = await summarise({ ...args, next, range: ' running'.repeat(900000) });
  expect(result.modelId).toBe('next');
  expect(oneShot.mock.calls.at(0)?.[0].modelId).toBe('prior');
  expect(oneShot.mock.calls.length).toBeGreaterThan(5);
  for (const [call] of oneShot.mock.calls.slice(1)) {
    expect(call.modelId).toBe('next');
    expect(o200kCount(call.prompt) + o200kCount(call.system ?? '')).toBeLessThanOrEqual(164000);
  }
});
it('L07 AC 16, L07 AC 19: two errors stop the summary and cancellation aborts a pending request', async () => {
  const { k, args, oneShot } = setup();
  oneShot.mockRejectedValue(new Error('offline'));
  await expect(summarise(args)).rejects.toMatchObject({ code: 'context.compaction_failed' });
  expect(oneShot).toHaveBeenCalledTimes(2);
  const stop = new AbortController();
  oneShot.mockImplementation(async () => new Promise(() => {}));
  const attempt = summarise({ ...args, signal: stop.signal });
  stop.abort();
  await expect(attempt).rejects.toMatchObject({ code: 'context.cancelled' });
  expect(oneShot.mock.calls.at(-1)?.[0].signal?.aborted).toBe(true);
  k.clock.advance(120000);
});

it('L07 AC 24: a budget refusal after the first map stops reduction and retry', async () => {
  const { args, oneShot } = setup();
  const refusal = new KodaError('context.budget_paused');
  oneShot.mockResolvedValueOnce({ text: valid(), usage: null, latencyMs: 1 });
  oneShot.mockRejectedValueOnce(refusal);
  await expect(
    summarise({
      ...args,
      range: ' part'.repeat(24000),
      model: { ...args.model, limit: 18000, buffer: 3200 },
    }),
  ).rejects.toBe(refusal);
  expect(oneShot).toHaveBeenCalledTimes(2);
});

it('L07 AC 27: small windows still map and reduce an oversized transcript within the usable budget', async () => {
  const { args, oneShot } = setup();
  const model = { ...args.model, limit: 8192, buffer: 2048 };
  const result = await summarise({ ...args, model, range: ' apple'.repeat(18000) + ' final-fact' });
  expect(result.text).toBe(valid());
  const calls = oneShot.mock.calls.map(([call]) => call);
  expect(calls.length).toBeGreaterThan(3);
  expect(calls.some((c) => c.prompt.includes('final-fact'))).toBe(true);
  for (const c of calls) {
    const tokens = summaryInputTokens(c.system ?? '', c.prompt);
    expect(tokens).toBeLessThanOrEqual(model.limit - model.buffer);
    expect(tokens + (c.maxOutputTokens ?? 0)).toBeLessThanOrEqual(model.limit);
  }
});

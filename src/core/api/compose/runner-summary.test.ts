import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { migratedTestDb, seedToolRun, type MigratedTestDb } from '../../db/testing';
import { summaryNetwork } from './runner-summary';

/** A summary asks for the money of its run like every other call (L09 §5.13, R5755). */

type Admission = Awaited<ReturnType<Parameters<typeof summaryNetwork>[1]['admit']>>;
let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

function setup() {
  const run = seedToolRun(t);
  const oneShot = vi.fn(async () => ({ text: 'Summary', usage: null, latencyMs: 0 }));
  const answers: ((answer: Admission) => void)[] = [];
  const admit = vi.fn(
    (_call: unknown, signal: AbortSignal | undefined) =>
      new Promise<Admission>((resolve) => {
        signal?.addEventListener('abort', () => resolve({ kind: 'cut' }));
        answers.push(resolve);
      }),
  );
  const stop = new AbortController();
  const ask = () =>
    summaryNetwork(t.db, { admit }, { oneShot }).oneShot({
      ...{ purpose: 'compaction', modelId: 'prv_1:m', prompt: 'Messages', maxOutputTokens: 2_000 },
      attribution: { runId: run.runId, sessionId: run.sessionId, agentId: run.agentId },
      signal: stop.signal,
    });
  return { run, oneShot, answers, admit, stop, ask };
}

it('L09 §5.13: a summary waits, is as long as it may be, and gives back what it held', async () => {
  const { run, oneShot, answers, admit, ask } = setup();
  const work = ask();
  await vi.waitFor(() => expect(answers).toHaveLength(1));
  expect(oneShot).not.toHaveBeenCalled();
  expect(admit.mock.calls[0]?.[0]).toMatchObject({ rootRunId: run.runId, maxOutputTokens: 2_000 });
  const settle = vi.fn();
  answers[0]?.({ kind: 'ok', maxOutputTokens: 1_500, clamped: true, settle });
  expect(await work).toMatchObject({ text: 'Summary' });
  expect(oneShot).toHaveBeenCalledWith(expect.objectContaining({ maxOutputTokens: 1_500, settle }));
  expect(settle).toHaveBeenCalled();
});

it('L09 §5.13: a failed summary gives back what it held', async () => {
  const { oneShot, answers, ask } = setup();
  oneShot.mockRejectedValueOnce(new Error('lost'));
  const work = ask();
  await vi.waitFor(() => expect(answers).toHaveLength(1));
  const settle = vi.fn();
  answers[0]?.({ kind: 'ok', maxOutputTokens: 1_500, clamped: true, settle });
  await expect(work).rejects.toThrow('lost');
  expect(settle).toHaveBeenCalled();
});

it('L09 §5.13: a stop ends the wait of a summary and no call is made', async () => {
  const { oneShot, answers, stop, ask } = setup();
  const work = ask();
  await vi.waitFor(() => expect(answers).toHaveLength(1));
  stop.abort();
  await expect(work).rejects.toMatchObject({ code: 'context.cancelled' });
  expect(oneShot).not.toHaveBeenCalled();
});

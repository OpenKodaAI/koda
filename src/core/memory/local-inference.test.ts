import { expect, it } from 'vitest';
import { testKernel } from '../kernel/testing';
import { createLocalInference } from './local-inference';

function fixture() {
  const { clock } = testKernel();
  const script = `
 import {parentPort} from 'node:worker_threads';
 parentPort.on('message',({op,texts})=>{
 if(op==='ocr')return;
 if(texts[0]==='short')return parentPort.postMessage([new Float32Array(384)]);
 if(texts[0]==='invalid')parentPort.postMessage([new Float32Array(2)]);
 else parentPort.postMessage(texts.map(id=>new Float32Array(384).fill(Number(id)||0)));
 });
 `;
  const local = createLocalInference({
    workerUrl: new URL('data:text/javascript,' + encodeURIComponent(script)),
    clock,
    cacheDir: 'unused',
  });
  return { clock, local };
}
it('discards failed channels, prioritizes interactive queries between batches and recovers after abort', async ({
  onTestFinished,
}) => {
  const { local } = fixture();
  onTestFinished(() => local.close());
  const c = new AbortController();
  await expect(local.embed(['invalid'], 'query', c.signal)).rejects.toMatchObject({
    code: 'embedding.unavailable',
  });
  for (const texts of [[], Array<string>(65).fill('1'), ['short', '1']]) {
    await expect(local.embed(texts, 'passage', c.signal)).rejects.toMatchObject({
      code: 'embedding.unavailable',
    });
  }
  const order: string[] = [];
  const calls = ['first', 'next', 'interactive'].map(async (id) => {
    await local.embed([id], id === 'interactive' ? 'query' : 'passage', c.signal);
    order.push(id);
  });
  await Promise.all(calls);
  expect(order).toEqual(['first', 'interactive', 'next']);
  const task = local.ocr(Uint8Array.of(1), c.signal);
  c.abort();
  await expect(task).rejects.toMatchObject({ code: 'embedding.unavailable' });
  await expect(local.embed(['ok'], 'query', new AbortController().signal)).resolves.toHaveLength(1);
});
it('bounds OCR page processing with an injected timer', async ({ onTestFinished }) => {
  const { local, clock } = fixture();
  onTestFinished(() => local.close());
  const task = local.ocr(Uint8Array.of(1), new AbortController().signal);
  await Promise.resolve();
  clock.advance(59999);
  expect(clock.pendingTimers()).toBe(1);
  clock.advance(1);
  await expect(task).rejects.toMatchObject({ code: 'embedding.unavailable' });
  expect(clock.pendingTimers()).toBe(0);
});

it('lets interactive queries overtake a large backfill without reordering the 64 outputs', async ({
  onTestFinished,
}) => {
  const { local } = fixture();
  onTestFinished(() => local.close());
  const signal = new AbortController().signal;
  const order: string[] = [];
  const ids = Array.from({ length: 64 }, (_, i) => String(i + 1));
  const batch = local.embed(ids, 'passage', signal).then((v) => {
    order.push('batch');
    return v;
  });
  await local.embed(['0'], 'query', signal);
  order.push('query');
  expect((await batch).map((v) => String(v[0]))).toEqual(ids);
  expect(order).toEqual(['query', 'batch']);
});
it('does not lose an ongoing embedding when a page times out', async ({ onTestFinished }) => {
  const { local, clock } = fixture();
  onTestFinished(() => local.close());
  const signal = new AbortController().signal;
  const task = local.ocr(Uint8Array.of(1), signal);
  void task.catch(() => {});
  const query = local.embed(['1'], 'query', signal);
  expect(clock.pendingTimers()).toBe(2);
  await expect(query).resolves.toHaveLength(1);
  clock.advance(60000);
  await expect(task).rejects.toMatchObject({ code: 'embedding.unavailable' });
});

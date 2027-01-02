import { describe, expect, it } from 'vitest';
import { testKernel } from '../kernel/testing';
import { createSpeechEngine } from './engine';
import { wav } from './testing';

/** Answers with the language, and with how many jobs it had. `zz` never answers. */
function fixture() {
  const { clock } = testKernel();
  const script = `
 import {parentPort} from 'node:worker_threads';
 let n=0;
 parentPort.on('message',({wav,language})=>{
 n+=1;
 if(language==='zz')return;
 if(language==='xx')return parentPort.postMessage({text:1});
 if(language==='dd')return parentPort.postMessage({failed:'damaged'});
 if(language==='ee')process.exit(1);
 parentPort.postMessage({text:(language??'auto')+' '+n+' '+wav.byteLength});
 });`;
  const engine = createSpeechEngine({
    workerUrl: new URL('data:text/javascript,' + encodeURIComponent(script)),
    clock,
    cacheDir: 'unused',
  });
  return { clock, engine };
}
const second = wav(1);
const code = (value: string) => ({ code: value });

describe('L14 §5.5.1: one recording at a time', () => {
  it('hears in the order of the presses, and ends after a pause', async ({ onTestFinished }) => {
    const { engine, clock } = fixture();
    onTestFinished(() => engine.close());
    expect(
      await Promise.all([engine.transcribe(second, 'pt'), engine.transcribe(second, undefined)]),
    ).toEqual(['pt 1 32044', 'auto 2 32044']);
    clock.advance(5 * 60_000);
    expect(clock.pendingTimers()).toBe(0);
    expect(await engine.transcribe(second, 'en')).toBe('en 1 32044');
  });

  it('ends a worker that hangs, and starts a new one', async ({ onTestFinished }) => {
    const { engine, clock } = fixture();
    onTestFinished(() => engine.close());
    const hung = engine.transcribe(second, 'zz');
    hung.catch(() => undefined);
    await new Promise((resolve) => setImmediate(resolve));
    clock.advance(64_000);
    await expect(hung).rejects.toMatchObject(code('voice.unavailable'));
    expect(await engine.transcribe(second, 'en')).toBe('en 1 32044');
  });

  it('gives up with the caller, with a wrong answer and with a crash', async ({
    onTestFinished,
  }) => {
    const { engine } = fixture();
    onTestFinished(() => engine.close());
    const stop = new AbortController();
    const left = engine.transcribe(second, 'zz', stop.signal);
    left.catch(() => undefined);
    await new Promise((resolve) => setImmediate(resolve));
    stop.abort();
    await expect(left).rejects.toMatchObject(code('voice.unavailable'));
    for (const language of ['xx', 'ee'])
      await expect(engine.transcribe(second, language)).rejects.toMatchObject(
        code('voice.unavailable'),
      );
    await expect(engine.transcribe(second, 'dd')).rejects.toMatchObject(
      code('embedding.integrity'),
    );
    expect(await engine.transcribe(second, 'en')).toBe('en 2 32044');
  });

  it('lets go of the model in the middle of a recording, and refuses what is no recording', async () => {
    const { engine } = fixture();
    const hung = engine.transcribe(second, 'zz');
    hung.catch(() => undefined);
    await new Promise((resolve) => setImmediate(resolve));
    await engine.release();
    await expect(hung).rejects.toMatchObject(code('voice.unavailable'));
    for (const bytes of [new Uint8Array(10), new Uint8Array(30 * 1024 * 1024)])
      await expect(engine.transcribe(bytes, undefined)).rejects.toMatchObject(
        code('voice.unavailable'),
      );
    await engine.close();
    await expect(engine.transcribe(second, 'en')).rejects.toMatchObject(code('voice.unavailable'));
  });
});

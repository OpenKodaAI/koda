import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { migratedTestDb } from '../db/testing';
import { KodaError } from '../kernel';
import { tempDir } from '../kernel/testing';
import { sizeOf } from './model';
import { speechFolder } from './store';
import { desktop, PART, speechFixture, wav } from './testing';

const end: (() => void)[] = [];
afterEach(() => {
  for (const stop of end.splice(0).reverse()) stop();
});

function harness(supported = true) {
  const t = migratedTestDb();
  const dir = tempDir();
  end.push(dir.cleanup, () => t.close());
  const cache = join(dir.path, 'models');
  return { t, cache, ...speechFixture(t, cache, supported) };
}
const offline = () => Promise.reject(new KodaError('embedding.download_failed'));

describe('L14 §5.5.1: the speech model of this computer', () => {
  it('fetches nothing before a person agrees at the computer', async () => {
    const { speech, part, files } = harness();
    await speech.start({ resume: true });
    expect(speech.status()).toMatchObject({
      supported: true,
      state: 'absent',
      received: 0,
      bytes: sizeOf(files),
      host: 'huggingface.co',
    });
    for (const principal of ['system', 'device:dev_1'] as const)
      expect(() => speech.download({ principal, clientId: 'x' } as never)).toThrow(
        expect.objectContaining({ code: 'rpc.forbidden' }),
      );
    await expect(speech.transcribe(wav(1), undefined)).rejects.toMatchObject({
      code: 'voice.unavailable',
    });
    expect(part).not.toHaveBeenCalled();
  });

  it('fetches the files in parts, tells the progress, and then hears', async () => {
    const { t, speech, part, cache, files, open } = harness();
    const before = t.feed.head();
    speech.download(desktop);
    expect(speech.status().state).toBe('downloading');
    const seen: number[] = [];
    part.mockImplementationOnce(async () => {
      seen.push(speech.status().received);
      return Buffer.from('{}');
    });
    await speech.idle();
    expect(part.mock.calls.map(([, range]) => [range.from, range.to])).toEqual([
      [0, 2],
      [0, PART],
      [PART, PART + 5],
      [0, 3],
    ]);
    expect(speech.status()).toMatchObject({ state: 'ready', received: sizeOf(files) });
    expect(speech.status().problem).toBeUndefined();
    // The yes, each part, and the end.
    expect(t.feed.head() - before).toBe(6);
    expect(await speech.transcribe(wav(1), 'pt')).toBe('Olá, Koda.');

    // Another start of Koda finds the files, and asks nobody.
    part.mockClear();
    const next = open();
    await next.start({ resume: true });
    expect(next.ready()).toBe(true);
    expect(part).not.toHaveBeenCalled();
    expect(readdirSync(cache)).toHaveLength(1);
  });

  it('goes on where a broken download stopped, also after Koda closed', async () => {
    const { t, speech, part, open } = harness();
    part.mockImplementationOnce(async () => Buffer.from('{}'));
    part.mockImplementationOnce(async () => new Uint8Array(PART).fill(7));
    part.mockImplementationOnce(offline);
    speech.download(desktop);
    await speech.idle();
    expect(speech.status()).toMatchObject({
      state: 'failed',
      problem: 'network',
      received: 2 + PART,
    });

    // By itself after a while, and again after a start.
    part.mockClear();
    part.mockImplementationOnce(offline);
    t.clock.advance(60_000);
    await vi.waitFor(() => expect(speech.status().state).toBe('failed'));
    expect(part.mock.calls.map(([, range]) => range)).toEqual([{ from: PART, to: PART + 5 }]);
    await speech.close();
    part.mockClear();
    const next = open();
    await next.start({ resume: true });
    await next.idle();
    expect(next.status().state).toBe('ready');
    expect(part.mock.calls.map(([, range]) => range.from)).toEqual([PART, 0]);
  });

  it('a person can try again at once', async () => {
    const { speech, part, t } = harness();
    part.mockImplementationOnce(offline);
    speech.download(desktop);
    await speech.idle();
    speech.download(desktop);
    await speech.idle();
    expect(speech.status().state).toBe('ready');
    expect(t.clock.pendingTimers()).toBe(0);
  });

  it('does not keep bytes that are not the pinned ones', async () => {
    const { speech, part, cache } = harness();
    part.mockImplementationOnce(async () => Buffer.from('xx'));
    speech.download(desktop);
    await speech.idle();
    expect(speech.status()).toMatchObject({ state: 'failed', problem: 'damaged' });
    speech.download(desktop);
    await speech.idle();
    expect(speech.status().state).toBe('ready');
    expect(readdirSync(cache)).toHaveLength(1);
  });

  it('says when the disk is full', async () => {
    const { speech, part } = harness();
    part.mockImplementationOnce(() =>
      Promise.reject(Object.assign(new Error('full'), { code: 'ENOSPC' })),
    );
    speech.download(desktop);
    await speech.idle();
    expect(speech.status().problem).toBe('no-space');
  });

  it('cancels a download, and deletes what came', async () => {
    const { speech, part, cache, open } = harness();
    let aborted = false;
    part.mockImplementationOnce(
      (_url, _range, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => {
            aborted = true;
            reject(new DOMException('Operation aborted', 'AbortError'));
          }),
        ),
    );
    speech.download(desktop);
    await vi.waitFor(() => expect(part).toHaveBeenCalled());
    await speech.remove(desktop);
    expect(aborted).toBe(true);
    expect(speech.status()).toMatchObject({ state: 'absent', received: 0 });
    expect(readdirSync(cache)).toEqual([]);
    part.mockClear();
    await open().start({ resume: true });
    expect(part).not.toHaveBeenCalled();
  });

  it('deletes the model and ends the worker that holds it', async () => {
    const { speech, engine, cache, files } = harness();
    speech.download(desktop);
    await speech.idle();
    await expect(
      speech.remove({ principal: 'system', clientId: 'x' } as never),
    ).rejects.toMatchObject({ code: 'rpc.forbidden' });
    await speech.remove(desktop);
    expect(engine.release).toHaveBeenCalledTimes(1);
    expect(existsSync(speechFolder(cache, files))).toBe(false);
    expect(speech.ready()).toBe(false);
  });

  it('fetches the model again when its files changed on the disk', async () => {
    const { speech, engine, cache, files } = harness();
    speech.download(desktop);
    await speech.idle();
    writeFileSync(join(speechFolder(cache, files), 'config.json'), '[]');
    engine.transcribe.mockRejectedValueOnce(new KodaError('embedding.integrity'));
    await expect(speech.transcribe(wav(1), undefined)).rejects.toMatchObject({
      code: 'voice.unavailable',
    });
    await speech.idle();
    expect(speech.ready()).toBe(true);
  });

  it('offers nothing where the model cannot run', async () => {
    const { speech, part } = harness(false);
    expect(speech.status().supported).toBe(false);
    expect(() => speech.download(desktop)).toThrow(
      expect.objectContaining({ code: 'voice.unavailable' }),
    );
    await speech.start({ resume: true });
    expect(part).not.toHaveBeenCalled();
  });
});

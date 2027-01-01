import { createHash } from 'node:crypto';
import { linkSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { MainClock } from '../crash-history';
import { smokeFlags } from './flags';
import { checkPin } from './helpers';
import { runSteps, STEPS_LIMIT_MS } from './runner';

/** Time moves only when a test says so. */
function clock() {
  let now = 0;
  const timers = new Set<{ at: number; fn: () => void }>();
  const fake: MainClock = {
    now: () => now,
    monotonic: () => now,
    setTimer(ms, fn) {
      const timer = { at: now + ms, fn };
      timers.add(timer);
      return () => void timers.delete(timer);
    },
  };
  return {
    fake,
    timers,
    advance(ms: number) {
      now += ms;
      for (const timer of timers)
        if (timer.at <= now) {
          timers.delete(timer);
          timer.fn();
        }
    },
  };
}
const right = (name: string) => ({ name, run: () => Promise.resolve('fine') });

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

it('takes the flag, with the file for a system without output', () => {
  expect(smokeFlags(['koda'])).toBeUndefined();
  expect(smokeFlags(['koda', '--smoke'])).toEqual({});
  expect(smokeFlags(['koda', '--smoke', '--smoke-report=a.json'])).toEqual({
    reportFile: resolve('a.json'),
  });
  expect(smokeFlags(['koda', '--smoke-report=a.json'])).toBeUndefined();
});

it('L29 AC 2: a failing step is named and the next ones still run', async () => {
  const { fake, timers } = clock();
  const broken = { name: 'sqlite-vec', run: () => Promise.reject(new Error('no such module')) };
  const done = await runSteps(fake, [right('core'), broken, right('node-pty')]);
  expect(done).toEqual([
    { name: 'core', ok: true, ms: 0, saw: 'fine' },
    { name: 'sqlite-vec', ok: false, ms: 0, error: 'no such module' },
    { name: 'node-pty', ok: true, ms: 0, saw: 'fine' },
  ]);
  expect(timers.size).toBe(0);
});

it('L29 AC 2: a step that hangs has the blame, and the run ends in time', async () => {
  const { fake, advance } = clock();
  const later = vi.fn(() => Promise.resolve('fine'));
  const run = runSteps(fake, [
    { name: 'node-pty', run: () => new Promise<string>(() => {}) },
    { name: 'ripgrep', run: later },
  ]);
  await Promise.resolve();
  advance(STEPS_LIMIT_MS);
  expect(await run).toEqual([
    { name: 'node-pty', ok: false, ms: STEPS_LIMIT_MS, error: 'no answer in time' },
    { name: 'ripgrep', ok: false, ms: 0, error: 'not run: the time was over' },
  ]);
  expect(later).not.toHaveBeenCalled();
});

it('L29 AC 2: a helper has to be the file of the manifest, with one name', () => {
  const dir = mkdtempSync(join(tmpdir(), 'koda-pin-'));
  dirs.push(dir);
  const file = join(dir, 'koda-hook');
  const pin = { size: 4, sha256: createHash('sha256').update('hook').digest('hex') };
  expect(() => checkPin(file, pin)).toThrow('missing');
  writeFileSync(file, 'hook');
  expect(() => checkPin(file, pin)).not.toThrow();
  writeFileSync(file, 'hack');
  expect(() => checkPin(file, pin)).toThrow('not the one of the manifest');
  writeFileSync(file, 'hook');
  linkSync(file, join(dir, 'second'));
  expect(() => checkPin(file, pin)).toThrow('second name');
});

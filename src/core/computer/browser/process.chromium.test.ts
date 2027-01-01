import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { realClock } from '../../kernel';
import { tempDir } from '../../kernel/testing';
import { actor, chromiumWorld, installedChromium, profile } from './chromium-fixture';
import { loadChromium } from './vendor';

/**
 * R4520: between the start of the browser and its row in `processes` nothing knows it. A Core that
 * dies there leaves no browser, because the browser ends with the pipe of its parent.
 */
const executable = installedChromium();
const library = createRequire(import.meta.url).resolve('playwright-core');

const PARENT = `
const { default: { chromium } } = await import(process.argv[2]);
const context = await chromium.launchPersistentContext(process.argv[4], {
  executablePath: process.argv[3], headless: true, chromiumSandbox: false,
  handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
});
const session = await context.browser().newBrowserCDPSession();
const { processInfo } = await session.send('SystemInfo.getProcessInfo');
console.log(JSON.stringify(processInfo.map(({ id }) => id)));
setInterval(() => {}, 1000);
`;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe.skipIf(executable === null || process.platform === 'win32')('a Core that dies', () => {
  let t: ReturnType<typeof tempDir>;
  beforeEach(() => (t = tempDir()));
  afterEach(() => t.cleanup());

  it('leaves no browser, also before the browser is in the table (R4520)', async () => {
    const script = join(t.path, 'parent.mjs');
    writeFileSync(script, PARENT);
    const parent = spawn(
      process.execPath,
      [script, pathToFileURL(library).href, executable ?? '', join(t.path, 'profile')],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    const pids = await new Promise<number[]>((resolve, reject) => {
      let text = '';
      parent.stdout.on('data', (chunk: Buffer) => {
        text += chunk.toString();
        if (text.endsWith('\n')) resolve(JSON.parse(text) as number[]);
      });
      parent.once('exit', (code) => reject(new Error(`the parent ended with ${String(code)}`)));
    });
    expect(pids.length).toBeGreaterThan(1);
    expect(pids.every(alive)).toBe(true);
    parent.kill('SIGKILL');
    await vi.waitFor(() => expect(pids.filter(alive)).toEqual([]), { timeout: 10_000 });
  });
});

describe.skipIf(executable === null)('a browser that nothing can end', () => {
  it('R5655: is killed when it let go of Koda and does not end', { timeout: 60_000 }, async () => {
    const started = async () => {
      const chromium = await loadChromium();
      return Object.assign(Object.create(chromium) as typeof chromium, {
        async launchPersistentContext(
          ...input: Parameters<typeof chromium.launchPersistentContext>
        ) {
          const context = await chromium.launchPersistentContext(...input);
          const close = context.close.bind(context);
          // The event comes, and the end of the process never does, as on a busy Windows.
          return Object.assign(context, {
            close: () => close().then(() => new Promise<void>(() => undefined)),
          });
        },
      });
    };
    const stop = vi.fn(() => Promise.resolve({ escalated: true }));
    const adopt = () => ({ processId: 'prc_1', ended: () => undefined, stop });
    const quick = {
      ...realClock,
      setTimer: (ms: number, fn: () => void) => realClock.setTimer(ms / 20, fn),
    };
    const t = migratedTestDb();
    const w = chromiumWorld({ ...t, close: () => undefined }, executable ?? '', {
      ...{ chromium: started, registry: { adopt }, clock: quick },
    });
    const { signal } = new AbortController();
    await w.engine.acquire({ actor: actor(1), profileId: profile(1), signal });
    await w.close();
    expect(stop).toHaveBeenCalledOnce();
    expect(w.reports.at(-1)).toMatchObject({ running: false });
    await vi.waitFor(() => t.close(), { timeout: 10_000 });
  });

  it(
    'R5357: is given up after a time, and takes nothing with it',
    { timeout: 60_000 },
    async () => {
      let endIt: () => Promise<void> = () => Promise.resolve();
      const started = async () => {
        const chromium = await loadChromium();
        return Object.assign(Object.create(chromium) as typeof chromium, {
          async launchPersistentContext(
            ...input: Parameters<typeof chromium.launchPersistentContext>
          ) {
            const context = await chromium.launchPersistentContext(...input);
            const close = context.close.bind(context);
            endIt = () => close();
            return Object.assign(context, { close: () => new Promise<void>(() => undefined) });
          },
        });
      };
      // The number of the process is another program now, so it never looks ended.
      const adopt = vi.fn(() => ({
        processId: 'prc_1',
        ended: () => undefined,
        stop: () => new Promise<never>(() => undefined),
      }));
      const quick = {
        ...realClock,
        setTimer: (ms: number, fn: () => void) => realClock.setTimer(ms / 20, fn),
      };
      const t = migratedTestDb();
      // The browser still has its profile then, and Windows removes no file that is open.
      const w = chromiumWorld({ ...t, close: () => undefined }, executable ?? '', {
        ...{ chromium: started, registry: { adopt }, clock: quick },
      });
      const { signal } = new AbortController();
      await w.engine.acquire({ actor: actor(1), profileId: profile(1), signal });
      expect(adopt).toHaveBeenCalledOnce();
      await w.close();
      expect(w.reports.at(-1)).toMatchObject({ running: false });
      await endIt();
      await vi.waitFor(() => t.close(), { timeout: 10_000 });
    },
  );
});

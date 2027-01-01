import { join } from 'node:path';
import { vi } from 'vitest';
import { CHROMIUM, hasChromium } from '../../../../test/fixtures/chromium';
import {
  createBrowserDialer,
  createBrowserEgress,
  randomToken,
  type BrowserEgressDeps,
} from '../../egress-proxy';
import type { Db } from '../../db';
import { realClock, type IdGenerator, type Logger } from '../../kernel';
import { createProcesses } from '../../processes';
import { buildChildEnv } from '../../secrets';
import type { ComputerActor } from '../ports';
import { createBrowserEngine, type Browser, type EngineDeps } from './engine';
import { createProfileFolders } from './profile-folder';
import { programOf } from './profile-lock';
import { loadChromium } from './vendor';

/** The engine with a real Chromium, a real listener and local sites. Not exported from `index.ts`. */

/** The Chromium of this machine: that of a container, or the one `playwright install` put there. */
export const installedChromium = (): string | null => (hasChromium ? CHROMIUM : null);

export const actor = (n: number, over: Partial<ComputerActor> = {}): ComputerActor => ({
  runId: `run_01JM0CK000000000000000000${n}`,
  sessionId: `ses_01JM0CK000000000000000000${n}`,
  conversationId: `cnv_01JM0CK000000000000000000${n}`,
  agentId: `agt_01JM0CK000000000000000000${n}`,
  hostId: null,
  unattended: false,
  ...over,
});
export const profile = (n: number) => `bpr_01JM0CK000000000000000000${n}`;

/** Public names of the tests. Each answer is an address of `PUBLIC`, which leads to a local site. */
export const PUBLIC = '93.184.1.1';

export function chromiumWorld(
  /** `migratedTestDb()`, which only a test may import. */
  t: { db: Db; ids: IdGenerator; logger: Logger; dir: string; close(): void },
  executablePath: string,
  over: Partial<EngineDeps> = {},
) {
  const blocked: { host: string; reason: string }[] = [];
  const names: Record<string, string[]> = {};
  const publicPort = { value: 0 };
  const koda: number[] = [];
  const asked = vi.fn<EngineDeps['mayReach']>(() => false);
  const reports: { pid: number; running: boolean }[] = [];
  const real = createBrowserDialer();
  const egressDeps: BrowserEgressDeps = {
    dialer: {
      resolve(host) {
        const answers = names[host] ?? (host.endsWith('.test') ? [PUBLIC] : null);
        if (answers) {
          const [first = PUBLIC] = answers;
          if (answers.length > 1) answers.shift();
          return Promise.resolve([first]);
        }
        // Chromium asks for hosts of its vendor by itself. No name of a test goes to a name server.
        const local = host === 'localhost' || /^[\d.:a-f]+$/.test(host);
        return local ? real.resolve(host) : Promise.reject(new Error('no such name'));
      },
      connect: (address, port) =>
        address === PUBLIC || address === '192.168.1.1'
          ? real.connect('127.0.0.1', publicPort.value)
          : real.connect(address, port),
    },
    events: { blocked: (event) => blocked.push({ host: event.host, reason: event.reason }) },
    killEngaged: () => false,
    ownPorts: () => koda,
    ownAddresses: () => new Set(),
    token: randomToken,
    logger: t.logger,
  };
  const processes = createProcesses({
    db: t.db,
    clock: realClock,
    ids: t.ids,
    logger: t.logger,
    bootId: 'boot-1',
    platform: process.platform,
    envPolicy: { isAllowedName: () => true },
  });
  const folders = createProfileFolders(join(t.dir, 'browser-profiles'));
  const engine: Browser = createBrowserEngine({
    clock: realClock,
    ids: t.ids,
    logger: t.logger,
    platform: process.platform,
    downloadsRoot: join(t.dir, 'browser-downloads'),
    folders,
    egress: createBrowserEgress(egressDeps),
    registry: processes.registry,
    installer: {
      ready: () => Promise.resolve({ executablePath }),
      install: () => Promise.resolve(),
      status: () => ({
        engineInstalled: true,
        installable: false,
        installing: null,
        installFailed: false,
        channels: [],
      }),
      failure: () => null,
      stop: () => Promise.resolve(),
      sweep: () => Promise.resolve(),
    },
    env: () =>
      buildChildEnv({
        consumer: 'browser-driver',
        source: process.env,
        platform: process.platform,
        set: { PLAYWRIGHT_BROWSERS_PATH: join(t.dir, 'ms-playwright') },
      }),
    chromium: loadChromium,
    settings: () => ({ enabled: true, headless: true, idleMinutes: 10 }),
    mayReach: asked,
    windowAgent: () => 'Ada',
    onProfileUsed: () => Promise.resolve(),
    report: ({ pid, running }) => {
      reports.push({ pid, running });
      return Promise.resolve();
    },
    programOf: programOf(process.platform, processes.probe),
    // The tests run as root in a container, where Chromium cannot start its sandbox.
    chromiumSandbox: false,
    ...over,
  });
  return {
    dir: t.dir,
    db: t.db,
    engine,
    programOf: programOf(process.platform, processes.probe),
    folders,
    processes,
    blocked,
    names,
    publicPort,
    koda,
    asked,
    reports,
    async close() {
      const begun = realClock.monotonic();
      await engine.shutdown();
      const took = Math.round(realClock.monotonic() - begun);
      try {
        t.close();
      } catch (error) {
        // A browser of Windows can live on and hold its folder. Nobody can ask a hosted runner later.
        if (process.platform !== 'win32') throw error;
        console.warn(`the folder of a browser stays (closed in ${took} ms): ${String(error)}`);
      }
      if (took > 10_000) console.warn(`a browser closed in ${took} ms`);
    },
  };
}

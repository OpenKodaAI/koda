import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { _electron, test as base, type ElectronApplication, type Page } from '@playwright/test';
import { mainWindow, startObservedWindow } from '../../e2e/electron/launch';
import { copyKept, removeFolder, tempFolder } from '../seed/kept';
import { LARGE, type SeedSpec } from '../seed/spec';
import { markOf, PROBE } from './probe';

const root = resolve(import.meta.dirname, '../..');
const program = createRequire(import.meta.url)('electron') as string;
const KEPT = ['PATH', 'SystemRoot', 'WINDIR', 'PATHEXT', 'ComSpec', 'DISPLAY', 'XAUTHORITY'];

interface Place {
  dataDir: string;
  profile: string;
  home: string;
}

function command({ dataDir, profile, home }: Place) {
  // The ledger of the seed is in this zone. In another one, a Core moves all of it first.
  const env: Record<string, string> = {
    HOME: home,
    USERPROFILE: home,
    KODA_DATA_DIR: dataDir,
    TZ: 'UTC',
  };
  for (const name of KEPT) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  const args = [
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    `--user-data-dir=${profile}`,
    '.',
  ];
  return { env, args };
}

/** The end of the newest log, where the Core writes the marks of the window. */
function marksSince(dataDir: string, sizes: Map<string, number>): string {
  const logs = join(dataDir, 'logs');
  if (!existsSync(logs)) return '';
  let text = '';
  for (const entry of readdirSync(logs, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const from = sizes.get(entry.name) ?? 0;
    text += readFileSync(join(logs, entry.name)).subarray(from).toString('utf8');
  }
  return text;
}

/**
 * One start without the test driver, which would hold the app back: from the spawn of the process to
 * the mark `interactive`. The app ends again before this returns.
 */
export async function timedStart(place: Place): Promise<number> {
  const logs = join(place.dataDir, 'logs');
  const sizes = new Map<string, number>();
  if (existsSync(logs))
    for (const entry of readdirSync(logs, { withFileTypes: true }))
      if (entry.isFile()) sizes.set(entry.name, readFileSync(join(logs, entry.name)).length);
  const { env, args } = command(place);
  const from = performance.timeOrigin + performance.now();
  const child = spawn(program, args, { cwd: root, env, stdio: 'ignore' });
  try {
    for (const until = Date.now() + 60_000; Date.now() < until; await wait(25)) {
      const line = marksSince(place.dataDir, sizes)
        .split('\n')
        .find((text) => text.includes('"perf mark"') && text.includes('"interactive"'));
      if (line) return Number((JSON.parse(line) as { atMs: number }).atMs) - from;
    }
    throw new Error('the window did not become interactive');
  } finally {
    const gone = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
    child.kill('SIGTERM');
    if ((await Promise.race([gone.then(() => 'gone'), wait(15_000)])) !== 'gone')
      child.kill('SIGKILL');
    await gone;
  }
}

export interface Desk {
  app: ElectronApplication;
  page: Page;
  place: Place;
}

/** An app whose agents still work asks before it quits, and nobody is there to answer. */
async function ended(app: ElectronApplication): Promise<void> {
  const child = app.process();
  const late = setTimeout(() => child.kill('SIGKILL'), 10_000);
  await app.close().finally(() => clearTimeout(late));
}

/** The workspace of one file of measurements, and the windows on it. */
export class PerfDesk {
  private readonly made: string[] = [];
  private readonly open = new Set<ElectronApplication>();

  place(spec: SeedSpec = LARGE): Place {
    const { dir } = copyKept(spec);
    this.made.push(dir);
    return { dataDir: dir, profile: this.folder(), home: this.folder() };
  }

  folder(): string {
    const path = tempFolder();
    this.made.push(path);
    return path;
  }

  /** Opens the app with the probe in its page, and waits until it is interactive. */
  async launch(place: Place, extra: Record<string, string> = {}): Promise<Desk> {
    const { env, args } = command(place);
    const app = await _electron.launch({
      cwd: root,
      args: [...args, '--koda-test-wait-for-window'],
      env: { ...env, ...extra },
    });
    this.open.add(app);
    app.once('close', () => this.open.delete(app));
    await app.firstWindow();
    await app.context().addInitScript(PROBE);
    await startObservedWindow(app);
    const page = await mainWindow(app);
    await markOf(page, 'interactive');
    return { app, page, place };
  }

  async dispose(): Promise<void> {
    await Promise.allSettled([...this.open].map(ended));
    for (const path of this.made) removeFolder(path);
  }
}

export const test = base.extend<object, { desk: PerfDesk }>({
  desk: [
    // eslint-disable-next-line no-empty-pattern -- Playwright reads the fixtures from this pattern
    async ({}, use) => {
      const desk = new PerfDesk();
      try {
        await use(desk);
      } finally {
        await desk.dispose();
      }
    },
    { scope: 'worker' },
  ],
});

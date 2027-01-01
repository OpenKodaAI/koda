import type { BrowserWindow } from 'electron';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { type Electron, expect, type ElectronApplication, type Page } from '@playwright/test';

/** Helpers of the Electron smoke tests: launch on a temp data dir, find the main window, RPC. */

export interface SupervisorView {
  pid: number | undefined;
  coreEpoch: number;
  state: string;
}

const APP_URL = /^app:\/\/koda\//;

/** The desktop takes Electron's profile lock before it resolves KODA_DATA_DIR. */
function desktopArgs(profile: string): string[] {
  return [
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    // Playwright gives it to the app that it starts. Without it a Mac asks for the login keychain, which
    // an empty home folder does not have, and no program ends below that question.
    ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
    `--user-data-dir=${profile}`,
    '.',
  ];
}

/** Not `app.process()`: on Windows Playwright starts the app through `cmd.exe`. */
const program = () => createRequire(join(process.cwd(), 'package.json'))('electron') as string;

/** A real second executable sharing the first desktop's profile lock. */
export async function launchAgain(
  env: Record<string, string>,
  profile: string,
  args: string[] = [],
  expected = 0,
) {
  const start = performance.now();
  const second = spawn(program(), [...desktopArgs(profile), ...args], {
    env,
    stdio: 'ignore',
    timeout: 1_000,
    killSignal: 'SIGKILL',
  });
  const [exitCode, signal] = await once(second, 'exit');
  const elapsed = performance.now() - start;
  expect({ exitCode, signal }).toEqual({ exitCode: expected, signal: null });
  expect(elapsed).toBeLessThanOrEqual(1_000);
}

/** A start of the same binary for one flag. It ends by itself. */
export async function runFlag(env: Record<string, string>, profile: string, args: string[]) {
  const child = spawn(program(), [...desktopArgs(profile), ...args], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 65_000,
    killSignal: 'SIGKILL',
  });
  let output = '';
  child.stdout.on('data', (part: Buffer) => (output += part.toString()));
  let errors = '';
  child.stderr.on('data', (part: Buffer) => (errors += part.toString()));
  const [code, signal] = (await once(child, 'close')) as [number | null, NodeJS.Signals | null];
  // Why it did not end by itself.
  if (signal) console.warn(`${args.join(' ')} ended by ${signal}:\n${errors.slice(-4_000)}`);
  return { code, output };
}

const repliesByApp = new WeakMap<ElectronApplication, unknown[]>();

/** No parent environment merge. Only the isolated scenario may construct this environment. */
export async function launch(
  electron: Electron,
  env: Record<string, string>,
  profile: string,
  replies: unknown[],
  args: string[] = [],
): Promise<ElectronApplication> {
  const app = await electron.launch({
    args: [...desktopArgs(profile), '--koda-test-wait-for-window', ...args],
    env,
  });
  repliesByApp.set(app, replies);
  return app;
}

/** Attach the observer to the real application target before releasing its first load. */
export async function startObservedWindow(app: ElectronApplication): Promise<Page> {
  await app.firstWindow();
  const id = await app.evaluate(
    () => (globalThis as { kodaFirstNavigation?: { id: number } }).kodaFirstNavigation?.id,
  );
  if (!id) throw new Error('Missing first desktop navigation barrier');
  let observed: Page | undefined;
  const seen = new Set<number | undefined>();
  await expect
    .poll(
      async () => {
        for (const candidate of app.windows()) {
          if (candidate.isClosed()) continue;
          const window = await app.browserWindow(candidate).catch((error) => {
            if (!candidate.isClosed()) throw error;
            return undefined;
          });
          if (!window) continue;
          try {
            const windowId = await window.evaluate((target: BrowserWindow | null) => target?.id);
            seen.add(windowId);
            if (windowId === id) {
              observed = candidate;
              return true;
            }
          } finally {
            await window.dispose();
          }
        }
        return { id, watched: [...seen], pages: app.windows().length };
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  if (!observed) throw new Error('Application target closed before observation');
  const target: Page = observed;
  const attached = await app.evaluate(({ BrowserWindow }, expected) => {
    const gate = (globalThis as { kodaFirstNavigation?: { id: number; start(): void } })
      .kodaFirstNavigation;
    if (gate?.id !== expected) return false;
    const url = BrowserWindow.fromId(expected)?.webContents.getURL();
    if (url !== '' && url !== 'about:blank') return false;
    gate.start();
    return true;
  }, id);
  if (!attached) throw new Error('Unexpected first desktop document');
  return target;
}

/**
 * The window showing the renderer. `firstWindow()` is not enough: on a fresh data dir the
 * supervisor's "Updating your data…" window (L01 §5.1) can open first, and the main window starts
 * on `about:blank` until its `loadURL` commits. Waits for a window that has navigated to the app.
 */
export async function mainWindow(app: ElectronApplication, timeout = 30_000): Promise<Page> {
  await app.firstWindow();
  const find = () => app.windows().find((window) => APP_URL.test(window.url()));
  try {
    await expect.poll(() => find() !== undefined, { timeout }).toBe(true);
  } catch (cause) {
    // Report only lifecycle state. A full URL may contain a private route or inline document.
    const state = await app
      .evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map(({ webContents }) => {
          const url = webContents.getURL();
          return {
            document:
              !url || url === 'about:blank'
                ? 'blank'
                : url.startsWith('app://koda/')
                  ? 'app'
                  : 'other',
            loading: webContents.isLoadingMainFrame(),
            crashed: webContents.isCrashed(),
          };
        }),
      )
      .catch(() => null);
    const pages = app.windows().map((page) => ({
      document: APP_URL.test(page.url()) ? 'app' : page.url() === 'about:blank' ? 'blank' : 'other',
      closed: page.isClosed(),
    }));
    throw new Error(`Desktop navigation failed: ${JSON.stringify({ state, pages })}`, { cause });
  }
  const page = find();
  if (!page) throw new Error('no window reached the app');
  await page.waitForLoadState('domcontentloaded');
  return page;
}

export function supervisor(app: ElectronApplication): Promise<SupervisorView> {
  return app.evaluate(() => {
    const s = (globalThis as { kodaSupervisor?: SupervisorView }).kodaSupervisor;
    if (!s) throw new Error('supervisor not exposed');
    return { pid: s.pid, coreEpoch: s.coreEpoch, state: s.state };
  });
}

/** The Core answers. A start on a busy runner takes longer than Playwright waits by itself. */
export const coreRuns = (app: ElectronApplication) =>
  expect.poll(async () => (await supervisor(app)).state, { timeout: 30_000 }).toBe('running');

type TestRpcOutcome = { ok: true; value: unknown } | { ok: false; code: string };

/**
 * A procedure call through main's test-build harness port (`src/main/test-rpc.ts`): a real
 * window-type port to the Core, principal `local-desktop`. Throws with the error code.
 */
export async function rpc<T = unknown>(
  app: ElectronApplication,
  path: string,
  input: unknown = {},
): Promise<T> {
  const outcome = await app.evaluate(
    (_electron, [p, i]) => {
      const call = (
        globalThis as { kodaTestRpc?: (path: string, input: unknown) => Promise<TestRpcOutcome> }
      ).kodaTestRpc;
      if (!call) throw new Error('kodaTestRpc missing: build with --mode test');
      return call(p, i);
    },
    [path, input] as const,
  );
  repliesByApp.get(app)?.push(outcome);
  if (!outcome.ok) throw new Error(`${path} failed: ${outcome.code}`);
  return outcome.value as T;
}

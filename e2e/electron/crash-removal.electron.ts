import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';
import { makeCanary } from '../../test/canaries';
import { test, type DesktopScenario } from './desktop';
import { coreRuns, mainWindow, rpc, supervisor } from './launch';

/** Crash reports and removal with the real app (L29 §5.9, §5.11; L01 §3.6; L02 AC 30). */

async function started(desktop: DesktopScenario) {
  const app = await desktop.launch();
  await mainWindow(app);
  await coreRuns(app);
  return app;
}

/**
 * Windows has no signals. A thread that breaks without a debugger ends its process as any fault does.
 * `DebugBreakProcess` breaks only where a debugger is, so the thread runs the break itself. Its
 * address is the same in every process until the next start of the computer.
 */
function crash(pid: number) {
  if (process.platform !== 'win32') return void process.kill(pid, 'SIGSEGV');
  const calls = `
    [DllImport("kernel32.dll")] public static extern IntPtr GetModuleHandle(string name);
    [DllImport("kernel32.dll")] public static extern IntPtr GetProcAddress(IntPtr module, string name);
    [DllImport("kernel32.dll")] public static extern IntPtr CreateRemoteThread(
      IntPtr process, IntPtr rights, UIntPtr stack, IntPtr start, IntPtr value, uint flags, IntPtr id);`;
  execFileSync('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    `Add-Type -Namespace Koda -Name Fault -MemberDefinition '${calls}'
     $none = [IntPtr]::Zero
     $break = [Koda.Fault]::GetProcAddress([Koda.Fault]::GetModuleHandle('kernel32.dll'), 'DebugBreak')
     $process = (Get-Process -Id ${pid}).Handle
     $made = [Koda.Fault]::CreateRemoteThread($process, $none, [UIntPtr]::Zero, $break, $none, 0, $none)
     if ($break -eq $none -or $made -eq $none) { exit 1 }`,
  ]);
}

/** A native crash of the Core and one of a window, with a dump of each. */
async function crashBoth(app: ElectronApplication, desktop: DesktopScenario) {
  desktop.dumpsMemory = true;
  const dumps = () => {
    const root = join(desktop.dataDir, 'Crashpad');
    if (!existsSync(root)) return 0;
    return readdirSync(root, { recursive: true }).filter((name) => String(name).endsWith('.dmp'))
      .length;
  };
  const before = await supervisor(app);
  if (!before.pid) throw new Error('no Core');
  crash(before.pid);
  await expect
    .poll(async () => (await supervisor(app)).coreEpoch, { timeout: 30_000 })
    .toBe(before.coreEpoch + 1);
  await coreRuns(app);
  // `forcefullyCrashRenderer` leaves a dump without a fault on macOS, which is no crash report.
  const page = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.webContents.getOSProcessId(),
  );
  if (!page) throw new Error('no window');
  crash(page);
  await expect.poll(dumps, { timeout: 20_000 }).toBe(2);
  // The dump is there before the process is gone. The app closes as a person closes it: after the
  // window is back, with a page of a new process.
  await expect
    .poll(
      () =>
        app.evaluate(({ BrowserWindow }, old) => {
          const contents = BrowserWindow.getAllWindows()[0]?.webContents;
          if (!contents || contents.isCrashed() || contents.isLoading()) return false;
          return contents.getOSProcessId() !== old;
        }, page),
      { timeout: 30_000 },
    )
    .toBe(true);
}

const files = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []);

test('L29 AC 16, L02 AC 30: a crash writes and sends nothing while the reports are off', async ({
  desktop,
}) => {
  test.setTimeout(120_000);
  const server = await desktop.provider([]);
  const dsn = server.url.replace('http://', 'http://key@') + '/1';
  let app = await started(desktop);
  await rpc(app, 'settings.set', { key: 'diagnostics.crashUpload.endpoint', value: dsn });
  await crashBoth(app, desktop);
  await app.close();

  app = await started(desktop);
  expect(await rpc(app, 'app.crashUploadStatus')).toMatchObject({ enabled: false, queued: 0 });
  expect(files(join(desktop.dataDir, 'crash')).filter((n) => !n.startsWith('core-'))).toEqual([]);
  // Yes after the crash is no yes to the crash: the person had not agreed then.
  await rpc(app, 'settings.set', { key: 'diagnostics.crashUpload.enabled', value: true });
  await expect.poll(() => files(join(desktop.dataDir, 'crash'))).toContain('state.json');
  expect(files(join(desktop.dataDir, 'crash', 'outbox'))).toEqual([]);
  expect(server.requests).toEqual([]);
  await app.close();
});

test('L29 AC 16, L01 AC 29: the next start sends one report for each crash, and no memory', async ({
  desktop,
}) => {
  test.setTimeout(120_000);
  const canary = makeCanary();
  const server = await desktop.provider([
    ({ path: at }) => (at.startsWith('/api/1/envelope') ? { status: 200, text: '{}' } : undefined),
  ]);
  const dsn = server.url.replace('http://', 'http://key@') + '/1';
  let app = await started(desktop);
  await rpc(app, 'settings.set', { key: 'diagnostics.crashUpload.endpoint', value: dsn });
  await rpc(app, 'settings.set', { key: 'diagnostics.crashUpload.enabled', value: true });
  await expect.poll(() => files(join(desktop.dataDir, 'crash'))).toContain('state.json');
  // Text of a person in the memory of the Core and of the window that crash.
  await rpc(app, 'agents.create', { name: canary }).catch(() => undefined);
  await rpc(app, 'settings.profileUpdate', { displayName: canary }).catch(() => undefined);
  await crashBoth(app, desktop);
  expect(server.requests).toEqual([]);
  await app.close();

  app = await started(desktop);
  await expect.poll(() => server.requests.length, { timeout: 30_000 }).toBe(2);
  const bodies = server.requests.map(({ body }) => body);
  const events = bodies.map((body) => JSON.parse(body.split('\n')[2] ?? '') as object);
  const kinds = events.map((event) => JSON.stringify(event).match(/"process":"(\w+)"/)?.[1]);
  expect(kinds.sort()).toEqual(['core', 'renderer']);
  for (const body of bodies) {
    expect(body).not.toContain(canary);
    expect(body).not.toContain(desktop.homeDir);
    expect(body).not.toContain('MDMP');
    expect(body.length).toBeLessThan(64_000);
  }
  await expect.poll(() => files(join(desktop.dataDir, 'crash', 'outbox'))).toEqual([]);
  expect(await rpc(app, 'app.crashUploadStatus')).toMatchObject({ enabled: true, queued: 0 });
  await app.close();

  // Each dump is told once.
  app = await started(desktop);
  await rpc(app, 'settings.set', { key: 'diagnostics.crashUpload.enabled', value: false });
  await expect.poll(() => existsSync(join(desktop.dataDir, 'crash', 'state.json'))).toBe(false);
  expect(server.requests).toHaveLength(2);
  await app.close();
});

test('L01 AC 35, L29 AC 20: --prepare-removal keeps the data or takes all of it, without a window', async ({
  desktop,
}) => {
  test.setTimeout(120_000);
  const app = await started(desktop);
  await rpc(app, 'settings.set', { key: 'theme', value: 'dark' });
  // Electron for Windows writes empty lines first, to begin below the prompt of a console.
  const prepare = async (...flags: string[]) => {
    const { code, output } = await desktop.runFlag(['--prepare-removal', ...flags]);
    return { code, said: output.split(/\r?\n/).filter(Boolean) };
  };
  const beside = await prepare('--wipe-data');
  expect(beside).toEqual({ code: 1, said: ['prepare-removal: Koda is running; quit it first'] });
  await app.close();

  const keep = await prepare();
  expect(keep).toEqual({ code: 0, said: ['wake-timers: ok', 'login-item: ok'] });
  expect(statSync(join(desktop.dataDir, 'koda.db')).size).toBeGreaterThan(0);

  const all = await prepare('--wipe-data');
  expect(all).toEqual({
    code: 0,
    said: ['wake-timers: ok', 'login-item: ok', 'secrets: ok', 'data: ok'],
  });
  expect(files(desktop.dataDir)).toEqual([]);
  if (process.platform === 'linux') {
    const autostart = join(desktop.homeDir, '.config', 'autostart');
    for (const name of files(autostart))
      expect(readFileSync(join(autostart, name), 'utf8')).not.toContain('koda');
  }
});

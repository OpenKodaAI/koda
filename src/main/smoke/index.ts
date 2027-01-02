import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app } from 'electron';
import type { BuildManifest } from '@koda/contracts/build-manifest';
import { realMainClock } from '../crash-history';
import { smokeCore } from './core';
import { guideStep, helperSteps, keychainStep, partsStep, ripgrepStep } from './helpers';
import { driverStep, modulesStep, terminalStep, waylandStep } from './processes';
import { SmokeReportSchema, type SmokeReport } from './report';
import { runSteps, type Step } from './runner';
import { devToolsStep, fusesStep, manifestStep, readManifest } from './shell';

export { smokeFlags } from './flags';

/** A closed port of this computer. A request that somebody forgot fails instead of leaving. */
const NOWHERE = 'http://127.0.0.1:9';

/**
 * `--smoke` (L29 §5.7): checks the packed app from inside and ends it. It needs no screen of a
 * person, no network and no data, and what it makes is in one folder that it deletes.
 */
export async function runSmoke({ reportFile }: { reportFile?: string | undefined }): Promise<void> {
  const started = realMainClock.monotonic();
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'koda-smoke-')));
  for (const name of ['userData', 'sessionData', 'crashDumps', 'logs'] as const)
    app.setPath(name, join(folder, 'electron'));
  for (const name of ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy'])
    process.env[name] = NOWHERE;
  // The Core and its children put their own temporary files here too.
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) process.env[name] = folder;
  // The graphics driver of Linux would keep a cache in the home folder.
  app.disableHardwareAcceleration();
  // The question is what a person gets, who does not set it.
  delete process.env['KODA_DEVTOOLS'];
  app.commandLine.appendSwitch('proxy-server', NOWHERE);
  // No entry of this run in the keychain of the computer.
  app.commandLine.appendSwitch('use-mock-keychain');
  app.commandLine.appendSwitch('password-store', 'basic');
  // Only this function ends the app, also after its last window.
  app.on('window-all-closed', () => {});
  await app.whenReady();
  app.dock?.hide();

  const resources = join(process.resourcesPath, 'resources');
  let manifest: BuildManifest | undefined;
  try {
    manifest = readManifest(resources);
  } catch {
    // The step says what is wrong with it.
  }
  const core = smokeCore(join(folder, 'data'), app.getVersion());
  const steps: Step[] = [
    manifestStep(resources),
    fusesStep,
    devToolsStep,
    core.step,
    modulesStep(folder),
    terminalStep(folder),
    driverStep,
    ...(process.platform === 'linux' ? [waylandStep(folder)] : []),
    ...(process.platform === 'darwin' ? [keychainStep(resources), guideStep(resources)] : []),
    ripgrepStep(join(process.resourcesPath, 'app.asar.unpacked')),
    ...(manifest ? [partsStep(resources, manifest), ...helperSteps(resources, manifest)] : []),
  ];
  const done = await runSteps(realMainClock, steps);
  await core.stop().catch(() => undefined);
  const report: SmokeReport = SmokeReportSchema.parse({
    koda: 'smoke',
    ok: app.isPackaged && done.every(({ ok }) => ok),
    version: app.getVersion(),
    commit: manifest?.commit ?? null,
    platform: process.platform,
    arch: process.arch,
    electron: process.versions.electron,
    packaged: app.isPackaged,
    track: manifest?.signingTrack ?? null,
    missingParts: manifest?.missingParts ?? [],
    ms: realMainClock.monotonic() - started,
    steps: done,
  });
  const line = JSON.stringify(report) + '\n';
  // A program with a window has no output on Windows unless its caller made one.
  if (reportFile) writeFileSync(reportFile, line);
  await new Promise<void>((resolve) => void process.stdout.write(line, () => resolve()));
  leave(folder, report.ok ? 0 : 1);
}

/**
 * Chromium writes its settings once more while it ends, also into a folder that was just deleted.
 * So its helper processes end first, and then this one, without that last write. On Windows the
 * files of a running program stay locked: `scripts/package/smoke.ts` deletes the rest there.
 */
function leave(folder: string, code: number): void {
  for (const { type, pid } of app.getAppMetrics())
    if (type !== 'Browser') {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // It ended by itself.
      }
    }
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // Locked on Windows.
  }
  (process as unknown as { reallyExit(code: number): never }).reallyExit(code);
}

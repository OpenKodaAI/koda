import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, BrowserWindow } from 'electron';
import { BuildManifestSchema, type BuildManifest } from '@koda/contracts/build-manifest';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { isolatedPreferences } from '../hardening';
import { wait } from './core';
import { fuseProblems, readFuses } from './fuses';
import type { Step } from './runner';

export const readManifest = (resources: string): BuildManifest =>
  BuildManifestSchema.parse(
    JSON.parse(readFileSync(join(resources, 'build-manifest.json'), 'utf8')),
  );

/** The manifest speaks of this very build, and no test hook is in it (L28 AC 12). */
export function manifestProblems(manifest: BuildManifest, app: { version: string }): string[] {
  const facts: [name: string, manifest: string, here: string][] = [
    ['version', manifest.version, app.version],
    ['platform', manifest.platform, process.platform],
    ['arch', manifest.arch, process.arch],
    ['contract', manifest.contractVersion, CONTRACT_VERSION],
  ];
  return facts
    .filter(([, said, here]) => said !== here)
    .map(([name, said, here]) => `${name} is ${here} and the manifest says ${said}`);
}

export const manifestStep = (resources: string): Step => ({
  name: 'build-manifest',
  run() {
    const manifest = readManifest(resources);
    const problems = manifestProblems(manifest, { version: app.getVersion() });
    if (__KODA_TEST_HOOKS__) problems.push('this is a test build');
    if (problems.length > 0) throw new Error(problems.join('; '));
    return Promise.resolve(`${manifest.signingTrack}, ${manifest.updateMode}`);
  },
});

export const fusesStep: Step = {
  name: 'fuses',
  async run() {
    const reading = await readFuses(process.execPath);
    const problems = fuseProblems(reading);
    if (problems.length > 0) throw new Error(problems.join(', '));
    return Object.entries(reading)
      .map(([name, state]) => `${name} ${state}`)
      .join(', ');
  },
};

/** A window with the preferences of every window of Koda does not open DevTools (L03 §5.8). */
export const devToolsStep: Step = {
  name: 'devtools',
  async run() {
    const window = new BrowserWindow({
      show: false,
      webPreferences: { ...isolatedPreferences(), partition: 'smoke' },
    });
    try {
      await window.loadURL('data:text/html,<title>Koda</title>');
      window.webContents.openDevTools({ mode: 'detach', activate: false });
      await wait(2_000);
      if (window.webContents.isDevToolsOpened()) throw new Error('DevTools opened');
      return 'closed';
    } finally {
      window.destroy();
    }
  },
};

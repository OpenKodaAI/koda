import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import configuration from '../../electron-builder.config';
import { preparePtyHelper } from '../../scripts/pty-helper.mjs';

interface Package {
  pnpm: { overrides: Record<string, string>; onlyBuiltDependencies: string[] };
  scripts: { postinstall: string };
}
const root = resolve(import.meta.dirname, '../..');
const config = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Package;
it('keeps the PTY helper unpacked and excludes all eight optional Copilot runtime binaries', () => {
  expect(config.scripts.postinstall).toBe('node scripts/pty-helper.mjs');
  expect(config.pnpm.onlyBuiltDependencies).toContain('node-pty');
  expect(configuration().asarUnpack).toContain('**/node_modules/node-pty/**');
  for (const os of ['win32', 'darwin', 'linux', 'linuxmusl'])
    for (const arch of ['arm64', 'x64']) {
      expect(
        config.pnpm.overrides[
          '@microsoft/copilot-sdk@2.0.15>@microsoft/copilot-sdk-' + os + '-' + arch
        ],
      ).toBe('-');
    }
});
it('refuses to ship a missing native helper on macOS', ({ onTestFinished }) => {
  const out = mkdtempSync(join(tmpdir(), 'koda-pty-stage-'));
  onTestFinished(() => rmSync(out, { recursive: true, force: true }));
  expect(() => preparePtyHelper(join(out, 'node-pty'), 'arm64')).toThrow();
});
it.skipIf(process.platform === 'win32')(
  'gives the staged helper execute permission without chmod on the package store',
  ({ onTestFinished }) => {
    const out = mkdtempSync(join(tmpdir(), 'koda-pty-pack-'));
    onTestFinished(() => rmSync(out, { recursive: true, force: true }));
    const module = join(out, 'node-pty');
    const folder = join(module, 'prebuilds', 'darwin-arm64');
    mkdirSync(folder, { recursive: true });
    const original = join(out, 'original');
    const helper = join(folder, 'spawn-helper');
    writeFileSync(original, 'fixture');
    chmodSync(original, 0o644);
    writeFileSync(join(folder, 'pty.node'), 'fixture module');
    linkSync(original, helper);
    preparePtyHelper(module, 'arm64');
    const staged = statSync(helper);
    expect(staged.mode & 0o777).toBe(0o755);
    expect(statSync(original).mode & 0o777).toBe(0o644);
    expect(staged.ino).not.toBe(statSync(original).ino);
    expect(readFileSync(helper, 'utf8')).toBe('fixture');
    preparePtyHelper(module, 'arm64');
    expect(statSync(helper).ino).toBe(staged.ino);
  },
);

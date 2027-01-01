import { createHash } from 'node:crypto';
import { chmodSync, linkSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it, onTestFinished } from 'vitest';
import { tempDir } from '../kernel/testing';
import { resolveRuntimeHelper, resolveWinsup } from './runtime-helper';

function fixture() {
  const root = tempDir('koda runtime helper ');
  onTestFinished(root.cleanup);
  const path = (...values: string[]) => join(root.path, ...values);
  const moduleUrl = pathToFileURL(path('chunks', 'runtime.js')).href;
  const entry = path('koda-hook.js');
  const options = {
    moduleUrl,
    execPath: process.execPath,
    developmentNode: null,
    electron: false,
    resourcesPath: root.path,
    platform: process.platform,
    arch: process.arch,
  };
  return { path, options, entry };
}

it('L05 §5.6 locates the headless entry beside the Core, including shared chunks', () => {
  const { path, options, entry } = fixture();
  expect(resolveRuntimeHelper(options)).toBeUndefined();
  writeFileSync(entry, 'export {};');
  const expected = { command: process.execPath, args: [entry] };
  expect(resolveRuntimeHelper(options)).toEqual(expected);
  const local = pathToFileURL(path('core-cli.js')).href;
  expect(resolveRuntimeHelper({ ...options, moduleUrl: local })).toEqual(expected);
  expect(
    resolveRuntimeHelper({ ...options, moduleUrl: pathToFileURL(path('source.ts')).href }),
  ).toBeUndefined();
  for (const execPath of ['node', path('missing'), path('')])
    expect(resolveRuntimeHelper({ ...options, execPath })).toBeUndefined();
  expect(resolveRuntimeHelper()).toBeUndefined();
});

it('L29 §5.2 confines dev Electron to its build interpreter and never executes Electron', () => {
  const { path, options, entry } = fixture();
  writeFileSync(entry, 'export {};');
  const desktop = { ...options, electron: true, execPath: path('electron') };
  writeFileSync(desktop.execPath, 'fixture', { mode: 0o700 });
  const dev = (developmentNode: string | null) =>
    resolveRuntimeHelper({ ...desktop, developmentNode });
  expect(dev(process.execPath)).toEqual({ command: process.execPath, args: [entry] });
  for (const value of [null, '', desktop.execPath, 'node', path('gone')])
    expect(dev(value)).toBeUndefined();
  if (process.platform !== 'win32') {
    chmodSync(desktop.execPath, 0o600);
    expect(resolveRuntimeHelper({ ...options, execPath: desktop.execPath })).toBeUndefined();
  }
});

it.each(['win32', 'darwin', 'linux'] as const)(
  'L29 §5.2 checks the packaged %s helper against the exact target and bytes',
  (platform) => {
    const { options, path, entry } = fixture();
    writeFileSync(entry, 'export {};');
    const target = { ...options, platform, electron: true, arch: 'arm64' };
    const command = path(
      'resources',
      'helpers',
      platform === 'win32' ? 'koda-hook.exe' : 'koda-hook',
    );
    const manifest = path('resources', 'build-manifest.json');
    const content = Buffer.alloc(65_539, 0x43);
    const sha256 = createHash('sha256').update(content).digest('hex');
    const installPin = (size: number, arch = target.arch) =>
      writeFileSync(
        manifest,
        JSON.stringify({
          hostHelpers: { [platform + '-' + arch]: { kodaHook: { sha256, size } } },
        }),
      );
    mkdirSync(path('resources', 'helpers'), { recursive: true });
    writeFileSync(command, content, { mode: 0o700 });
    expect(resolveRuntimeHelper(target)).toBeUndefined();
    writeFileSync(manifest, '{');
    expect(resolveRuntimeHelper(target)).toBeUndefined();
    installPin(content.length, 'x64');
    expect(resolveRuntimeHelper(target)).toBeUndefined();
    installPin(content.length + 1);
    expect(resolveRuntimeHelper(target)).toBeUndefined();
    installPin(content.length);
    expect(resolveRuntimeHelper(target)).toEqual({ command, args: [] });
    const alias = path('alternate');
    mkdirSync(alias);
    symlinkSync(
      path('resources'),
      join(alias, 'resources'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    expect(resolveRuntimeHelper({ ...target, resourcesPath: alias })).toBeUndefined();
    content[content.length - 1] = 0x20;
    writeFileSync(command, content);
    expect(resolveRuntimeHelper(target)).toBeUndefined();
    content[content.length - 1] = 0x43;
    writeFileSync(command, content);
    expect(resolveRuntimeHelper(target)).toEqual({ command, args: [] });
    linkSync(command, path('linked'));
    expect(resolveRuntimeHelper(target)).toBeUndefined();
  },
);

it('L05 §5.6 refuses an entry redirected outside the app bundle', () => {
  const { path, options } = fixture();
  mkdirSync(path('bundle'));
  writeFileSync(path('bundle', 'koda-hook.js'), 'export {};');
  symlinkSync(path('bundle'), path('aliased'), process.platform === 'win32' ? 'junction' : 'dir');
  const moduleUrl = pathToFileURL(path('aliased', 'core-cli.js')).href;
  expect(resolveRuntimeHelper({ ...options, moduleUrl })).toBeUndefined();
});

it('L01 AC 18: finds the program for Job Objects in the app and in the bundle of a host', () => {
  const { path, options } = fixture();
  const windows = { ...options, platform: 'win32' as const, arch: 'arm64' };
  const body = Buffer.from('winsup');
  const host = path('resources', 'host-helpers', 'win32-arm64', 'koda-winsup.exe');
  mkdirSync(path('resources', 'host-helpers', 'win32-arm64'), { recursive: true });
  writeFileSync(host, body, { mode: 0o755 });
  const sha256 = createHash('sha256').update(body).digest('hex');
  const pins = (hash: string) =>
    writeFileSync(
      path('resources', 'build-manifest.json'),
      JSON.stringify({
        hostHelpers: { 'win32-arm64': { kodaWinsup: { size: body.length, sha256: hash } } },
      }),
    );
  pins(sha256);
  expect(resolveWinsup({ ...windows, electron: true })).toBe(host);
  expect(resolveWinsup({ ...windows, electron: true, arch: 'x64' })).toBeUndefined();
  pins('0'.repeat(64));
  expect(resolveWinsup({ ...windows, electron: true })).toBeUndefined();

  const bundled = { ...windows, execPath: path('bin', 'node.exe') };
  expect(resolveWinsup(bundled)).toBeUndefined();
  mkdirSync(path('bin'));
  writeFileSync(path('bin', 'koda-winsup.exe'), body, { mode: 0o755 });
  expect(resolveWinsup(bundled)).toBe(path('bin', 'koda-winsup.exe'));
  expect(resolveWinsup({ ...bundled, platform: 'linux' })).toBeUndefined();
});

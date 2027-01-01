import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it, onTestFinished } from 'vitest';
import { tempDir } from '../../kernel/testing';
import { ask } from '../../../../test/fixtures/m10-remote-phone';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture } from './m4-fixture';
import { remoteOf } from './m10-remote-fixture';
import { readShell, shellFolder } from './m10-shell';

function build(folder: string) {
  mkdirSync(join(folder, 'assets'), { recursive: true });
  writeFileSync(join(folder, 'index.html'), '<!doctype html><title>Koda</title>');
  writeFileSync(join(folder, 'assets/app-1.js'), 'export {};');
  writeFileSync(join(folder, 'manifest.webmanifest'), '{}');
  return folder;
}
function temp() {
  const { path, cleanup } = tempDir('koda-shell-');
  onTestFinished(cleanup);
  return path;
}

it('L24 §5.8: the start page answers for the code page too, and nothing outside is served', () => {
  const root = temp();
  writeFileSync(join(root, 'secret.txt'), 'x');
  const shell = readShell(build(join(root, 'pwa')));
  expect(shell.file('/pair')).toEqual(shell.file('/'));
  expect(shell.file('/')?.type).toContain('text/html');
  expect(shell.file('/assets/app-1.js')?.type).toContain('text/javascript');
  expect(shell.file('/manifest.webmanifest')?.type).toBe('application/manifest+json');
  for (const path of ['/../secret.txt', '/assets', '/assets/../../secret.txt', '/none.js'])
    expect(shell.file(path), path).toBeUndefined();
});

it('L30 §5.12: the packaged Core has the app in its resources, a developer beside the bundle', () => {
  const root = temp();
  expect(shellFolder(root)).toBeUndefined();
  expect(shellFolder(build(join(root, 'pwa')).slice(0, -'/pwa'.length))).toBe(join(root, 'pwa'));
  const beside = build(join(temp(), 'out/pwa'));
  for (const file of ['index.js', 'chunks/runtime.js']) {
    const bundle = pathToFileURL(join(beside, '../main', file)).href;
    expect(shellFolder(undefined, bundle)).toBe(beside);
  }
});

it('L24 §5.3: the listener serves the app of this build', async () => {
  const resources = temp();
  build(join(resources, 'pwa'));
  const desktop = desktopFixture(
    () => startFakeProviderServer([...defaultRoutes]),
    undefined,
    undefined,
    undefined,
    () => ({ resourcesDir: resources }),
  );
  const remote = await remoteOf(await desktop());
  const get = (path: string) =>
    ask(
      remote.port,
      `GET ${path} HTTP/1.1\r\nHost: ${new URL(remote.origin).host}\r\nConnection: close\r\n\r\n`,
    );
  expect(await get('/pair')).toMatch(/^HTTP\/1\.1 200[^]*<title>Koda<\/title>$/);
  expect(await get('/assets/app-1.js')).toContain('immutable');
  expect(await get('/none.js')).toMatch(/^HTTP\/1\.1 404/);
});

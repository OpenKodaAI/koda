import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import { put, seedLocalStorage } from '../../src/main/legacy/fixture.test-support';
import { test } from './desktop';
import { coreRuns, rpc } from './launch';

interface All {
  device: { theme: string };
  workspace: { permissionMode: string };
}
test('L30 AC 32: import legacy preferences once from a read-only file origin before renderer edits', async ({
  desktop,
}) => {
  const { dir, files } = seedLocalStorage(desktop.profile, [
    put('koda.preferences', JSON.stringify({ state: { theme: 'light' }, version: 0 })),
    put('koda.settings', JSON.stringify({ state: { permissionMode: 'full-access' }, version: 0 })),
  ]);
  const check = () => {
    for (const [path, data] of Object.entries(files)) {
      expect(readFileSync(join(dir, path)).equals(data), path).toBe(true);
    }
  };
  // The application renderer writes its own origin into the same database on shutdown.
  const boot = async () => {
    const app = await desktop.launch({ beforeNavigation: true });
    const page = await app.firstWindow();
    expect(page.url()).toBe('about:blank');
    await coreRuns(app);
    return app;
  };
  const app = await boot();
  await expect.poll(async () => (await rpc<All>(app, 'settings.all')).device.theme).toBe('light');
  const all = await rpc<All>(app, 'settings.all');
  expect(all.device.theme).toBe('light');
  expect(all.workspace.permissionMode).toBe('ask');
  expect(await rpc(app, 'settings.legacyReview')).toEqual([
    { key: 'permissionMode', value: 'full-access' },
  ]);
  check();
  await rpc(app, 'settings.set', { key: 'theme', value: 'dark' });
  await rpc(app, 'settings.dismissLegacyReview', { keys: ['permissionMode'] });
  await app.close();
  check();
  const second = await boot();
  expect((await rpc<All>(second, 'settings.all')).device.theme).toBe('dark');
  expect(await rpc(second, 'settings.legacyReview')).toEqual([]);
  await second.close();
  check();
});

test('L30 §5.10.1 uses only post-clear settings after the origin is recreated', async ({
  desktop,
}) => {
  const meta = Buffer.from('META:file://');
  seedLocalStorage(
    desktop.profile,
    [
      [meta],
      [meta, Buffer.of(1)],
      put('koda.settings', JSON.stringify({ state: { branchPrefix: 'review/' }, version: 0 })),
    ],
    [put('koda.preferences', JSON.stringify({ state: { density: 'compact' }, version: 0 }))],
  );
  const app = await desktop.launch({ beforeNavigation: true });
  await coreRuns(app);
  const read = () =>
    rpc<{ device: { density: string }; workspace: Record<string, string> }>(app, 'settings.all');
  await expect.poll(async () => (await read()).workspace['git.branchPrefix']).toBe('review/');
  expect((await read()).device.density).toBe('comfortable');
  await app.close();
});

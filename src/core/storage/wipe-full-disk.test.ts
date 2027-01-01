import type * as NodeFs from 'node:fs';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { createInProcessClient, fakeHostBridge, openTestCore } from '../api/testing';
import { tempDir, testKernel } from '../kernel/testing';

/** Whether the disk has no block left for the marker of the wipe. */
const disk = vi.hoisted(() => ({ full: (): boolean => false }));

vi.mock('node:fs', async (original) => {
  const real = await original<typeof NodeFs>();
  const writeFile = (...args: Parameters<typeof NodeFs.writeFileSync>) => {
    if (String(args[0]).endsWith('koda.replace.json.tmp') && disk.full())
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
    real.writeFileSync(...args);
  };
  return { ...real, writeFileSync: writeFile, default: { ...real, writeFileSync: writeFile } };
});

let data: string;
beforeEach(() => {
  const dir = tempDir();
  data = dir.path;
  onTestFinished(() => {
    disk.full = () => false;
    dir.cleanup();
  });
});

function boot() {
  const kernel = testKernel();
  const asked: string[] = [];
  const t = openTestCore({}, data, {
    ports: {
      ...{ clock: kernel.clock, ids: kernel.ids },
      hostBridge: fakeHostBridge({
        'os.confirm': () => ({ confirmed: true }),
        'loginItem.remove': () => (asked.push('login item'), { ok: true, method: 'test' }),
        'power.cancelAllWakes': () => ({ ok: true, removed: 0 }),
      }),
    },
    storage: { restart: { request: (reason) => asked.push(reason) } },
  });
  onTestFinished(() => t.close());
  for (const name of ['cache', 'tmp']) mkdirSync(join(data, name), { recursive: true });
  writeFileSync(join(data, 'cache/page'), 'made again by itself');
  return { asked, client: createInProcessClient(t.core) };
}
const wipe = { confirm: 'delete-all', alsoWorkspaceFiles: false } as const;

it('L02 §5.11: deletes everything on a full disk, because the cache goes first', async () => {
  const { asked, client } = boot();
  disk.full = () => existsSync(join(data, 'cache/page'));
  await client.storage.wipe(wipe);
  expect(asked).toEqual(['login item', 'wipe']);
  expect(existsSync(join(data, 'koda.replace.json'))).toBe(true);
});

it('L02 §5.11: says that the disk is full when that is not enough, before any other step', async () => {
  const { asked, client } = boot();
  disk.full = () => true;
  await expect(client.storage.wipe(wipe)).rejects.toMatchObject({ code: 'storage.disk_full' });
  expect(asked).toEqual([]);
  expect(existsSync(join(data, 'koda.replace.json'))).toBe(false);
  expect(existsSync(join(data, 'koda.replace.json.tmp'))).toBe(false);
});

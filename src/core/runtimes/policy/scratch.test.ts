import { mkdir, readFile, readdir, rename, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { it, expect, onTestFinished, vi } from 'vitest';
import { tempDir } from '../../kernel/testing';
import { createRuntimeScratch, privateRuntimeFile } from './scratch';

function fixture() {
  const home = tempDir();
  onTestFinished(home.cleanup);
  return home.path;
}

it('L05 AC 20: private files are exclusive, confined and cleaned once across identical names', async () => {
  const root = fixture();
  const first = await createRuntimeScratch(root);
  const second = await createRuntimeScratch(root);
  expect(first.dir).not.toBe(second.dir);
  const content = Buffer.from('fixture');
  for (const name of ['mcp.json', 'settings.json', 'instructions.txt'])
    await first.write(name, content);
  for (const name of ['../other', 'bridge.token', 'extra'])
    await expect(first.write(name, content)).rejects.toMatchObject({
      code: 'runtime.blocked_by_policy',
    });
  await expect(first.write('mcp.json', content)).rejects.toMatchObject({ code: 'EEXIST' });
  if (process.platform !== 'win32') {
    expect((await stat(first.dir)).mode & 0o777).toBe(0o700);
    expect((await stat(join(first.dir, 'mcp.json'))).mode & 0o777).toBe(0o600);
  }
  await Promise.all([first.close(), first.close()]);
  await expect(stat(first.dir)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(first.write('mcp.json', content)).rejects.toMatchObject({
    code: 'runtime.blocked_by_policy',
  });
  await second.close();
});

it('L05 §5.6: a replacement directory receives neither launch files nor cleanup', async () => {
  const root = fixture();
  const lease = await createRuntimeScratch(root);
  const bytes = Buffer.from('fixture');
  await lease.write('settings.json', bytes);
  await rename(lease.dir, join(root, 'moved'));
  await mkdir(lease.dir, { mode: 0o700 });
  const marker = join(lease.dir, 'settings.json');
  await writeFile(marker, 'replacement');
  await expect(lease.write('instructions.txt', bytes)).rejects.toMatchObject({
    code: 'runtime.blocked_by_policy',
  });
  await expect(lease.close()).rejects.toMatchObject({ code: 'runtime.blocked_by_policy' });
  expect(await readdir(lease.dir)).toEqual(['settings.json']);
  expect(await readFile(marker, 'utf8')).toBe('replacement');
});

it('L05 §5.6: an interrupted write releases its handle and a later replacement survives cleanup', async () => {
  const path = join(fixture(), 'settings.json');
  const verify = vi.fn(async () => {});
  verify.mockResolvedValueOnce().mockRejectedValueOnce(new Error('interrupted'));
  await expect(privateRuntimeFile(path, 'fixture', verify)).rejects.toMatchObject({
    code: 'runtime.blocked_by_policy',
  });
  await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
  const remove = await privateRuntimeFile(path, 'fixture');
  await rename(path, path + '.first');
  await writeFile(path, 'replacement');
  await remove();
  expect(await readFile(path, 'utf8')).toBe('replacement');
});

it('L05 §5.6: reject a linked scratch parent before creating any process directory', async () => {
  const root = fixture();
  const target = fixture();
  await symlink(target, join(root, 'tmp'), process.platform === 'win32' ? 'junction' : 'dir');
  await expect(createRuntimeScratch(root)).rejects.toMatchObject({
    code: 'runtime.blocked_by_policy',
  });
  expect(await readdir(target)).toEqual([]);
});

it('L05 §5.6: closing during a launch write waits for the file and releases it', async () => {
  const lease = await createRuntimeScratch(fixture());
  const opening = lease.write('instructions.txt', Buffer.from('fixture'));
  await Promise.all([opening, lease.close()]);
  await expect(stat(lease.dir)).rejects.toMatchObject({ code: 'ENOENT' });
});

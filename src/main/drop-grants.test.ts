import { randomUUID } from 'node:crypto';
import { link, mkdtemp, mkdir, rm, stat, symlink, writeFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { grantDrop } from './drop-grants';

let root: string;
let file: string;
const token = 'a'.repeat(22);
const first = randomUUID();

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'koda-drops-')));
  file = join(root, 'report.txt');
  await writeFile(file, 'hello');
});
afterEach(async () => rm(root, { force: true, recursive: true }));

it('L03 AC 57: sends native file identities and the current window client, never an id from the renderer', async () => {
  const folder = join(root, 'folder');
  await mkdir(folder);
  const call = vi.fn(async () => ({ tokens: [token, token] }));
  const paths = [file, folder];
  const identities = await Promise.all(
    paths.map(async (path) => {
      const { dev, ino, size, mtimeNs } = await stat(path, { bigint: true });
      return { dev: String(dev), ino: String(ino), size: Number(size), mtimeNs: String(mtimeNs) };
    }),
  );
  await expect(grantDrop(paths, () => first, call)).resolves.toEqual([token, token]);
  expect(call).toHaveBeenCalledExactlyOnceWith({ clientId: first, paths, identities });
});

it('L03 AC 57, R5673: a file in a folder behind a link gets a grant for its real name', async () => {
  const behind = join(root, 'behind');
  await symlink(root, behind, process.platform === 'win32' ? 'junction' : 'dir');
  const call = vi.fn(async (_request: { paths: readonly string[] }) => ({ tokens: [token] }));
  await expect(grantDrop([join(behind, 'report.txt')], () => first, call)).resolves.toEqual([
    token,
  ]);
  expect(call.mock.calls[0]?.[0].paths).toEqual([file]);
});

it('refuses empty, excessive, forged, missing and aliased drop targets before issuing any grant', async () => {
  const call = vi.fn();
  const linked = join(root, 'hard-link');
  await link(file, linked);
  const redirected = join(root, 'redirect');
  await symlink(root, redirected, process.platform === 'win32' ? 'junction' : 'dir');
  for (const bad of [
    null,
    [],
    { paths: [root] },
    [1],
    ['report.txt'],
    [join(root, 'missing')],
    [file],
    [redirected],
    Array.from({ length: 201 }, () => root),
  ]) {
    await expect(grantDrop(bad, () => first, call)).rejects.toMatchObject({
      code: 'path.grant_invalid',
    });
  }
  await expect(grantDrop([root], () => undefined, call)).rejects.toMatchObject({
    code: 'path.grant_invalid',
  });
  expect(call).not.toHaveBeenCalled();
});

it('discards malformed replies and a grant that returned after a port handover', async () => {
  let current = first;
  for (const reply of [{ tokens: [] }, { tokens: [file] }, { tokens: [token, token] }, null]) {
    await expect(
      grantDrop(
        [file],
        () => current,
        async () => reply,
      ),
    ).rejects.toMatchObject({ code: 'path.grant_invalid' });
  }
  await expect(
    grantDrop(
      [file],
      () => current,
      async () => {
        current = randomUUID();
        return { tokens: [token] };
      },
    ),
  ).rejects.toMatchObject({ code: 'path.grant_invalid' });
});

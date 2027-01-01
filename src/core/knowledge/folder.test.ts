import { it, expect } from 'vitest';
import { join } from 'node:path';
import { writeFile, mkdir, symlink } from 'node:fs/promises';
import { tempDir } from '../kernel/testing';
import { walk } from './folder';
it('L13 AC 14, L13 AC 27: recheck the denylist and skip links, hidden paths, git, Koda exclusions and keys', async ({
  onTestFinished,
}) => {
  const t = tempDir();
  onTestFinished(() => t.cleanup());
  const root = join(t.path, 'root');
  await mkdir(root);
  for (const path of ['.git', 'secret', 'hidden', 'node_modules', 'unlisted', 'ok']) {
    await mkdir(join(root, path));
    await writeFile(join(root, path, 'notes.md'), 'fixture');
  }
  await writeFile(join(root, 'omit.log'), 'ignored');
  await writeFile(join(root, '.kodaignore'), 'secret/\n*.log');
  await writeFile(join(root, '.gitignore'), 'hidden/');
  for (const name of ['server.key', 'chain.PEM', 'id_deploy', 'settings.env'])
    await writeFile(join(root, 'ok', name), 'fixture');
  await symlink(t.path, join(root, 'escape'), 'junction');
  const list = async () => {
    const found = [];
    for await (const file of walk(
      root,
      [],
      (p) => !p.endsWith('unlisted'),
      new AbortController().signal,
    ))
      found.push(file.externalId);
    return found;
  };
  // L09 §5.2 step 18: a sensitive file is not indexed with the folder that holds it.
  expect((await list()).sort()).toEqual(['ok/notes.md', 'ok/settings.env']);
});

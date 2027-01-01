import { access, mkdir, rename, symlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migratedTestDb } from '../db/testing';
import { repositoryCache } from './cache';
import { Git } from './commands';
import { local } from './local';
import { collect, commit, gitFixture, putBlob } from './testing';

async function setup(algorithm: 'sha1' | 'sha256' = 'sha1') {
  const kernel = migratedTestDb();
  try {
    const t = await gitFixture(kernel, process.env);
    const { git, d, input, root } = t;
    if (algorithm === 'sha256') {
      d.cacheRoot = join(root, 'long-'.repeat(10), 'cache');
      await mkdir(d.cacheRoot, { recursive: true });
    }
    await git.init(algorithm, async () => {});
    const blob = await putBlob(git, 'committed');
    const revision = await commit(git, [
      '100644 blob ' + blob + '\ta.md',
      '100644 blob ' + blob + '\tdenied.md',
    ]);
    await git.run(['update-ref', 'refs/tags/release', revision], 1024, { inRepo: true });
    await git.run(['pack-refs', '--all'], 1024, { inRepo: true });
    await git.run(['repack', '-ad'], 1024, { inRepo: true });
    const work = join(root, 'picked');
    await mkdir(work);
    const meta = join(work, '.git');
    await rename(git.repo, meta);
    await writeFile(join(work, 'a.md'), 'uncommitted');
    const cache = repositoryCache(d);
    async function read(ref: string, previous?: string) {
      const lease = await cache.open(input);
      try {
        const reader = new Git(d, lease.home, input.signal);
        const result = await local(
          reader,
          lease,
          { ...input, source: { path: work }, ref, ...(previous ? { previous } : {}) },
          d.allowed,
        );
        return {
          revision: result.revision,
          files: await collect(result.files),
          removed: result.removed,
        };
      } finally {
        await lease.close();
      }
    }
    return { ...t, read, revision, meta, work, close: kernel.close };
  } catch (error) {
    kernel.close();
    throw error;
  }
}

describe('L13 AC 19: grant-scoped local repository', () => {
  it.each(['sha1', 'sha256'] as const)(
    'isolates hostile %s configuration, packed refs and objects from Git',
    async (algorithm) => {
      const t = await setup(algorithm);
      try {
        const marker = join(t.root, 'marker');
        await writeFile(
          join(t.meta, 'config'),
          '[core]\n\tfsmonitor = touch ' +
            marker +
            '\n[include]\n\tpath = broken\n[url "file:///untrusted"]\n\tinsteadOf = https://\n',
        );
        await writeFile(join(t.meta, 'broken'), 'INVALID CONFIGURATION');
        await writeFile(join(t.meta, 'objects', 'info', 'alternates'), join(t.root, 'outside'));
        const expected = {
          revision: t.revision,
          files: [{ name: 'a.md', bytes: Buffer.from('committed') }],
          removed: undefined,
        };
        expect(await t.read('HEAD')).toEqual(expected);
        expect(await t.read('release')).toEqual(expected);
        expect(await t.read(t.revision, t.revision)).toEqual({
          revision: t.revision,
          files: [],
          removed: [],
        });
        expect(t.usage).toEqual({ held: 0, workspace: 0, cache: 0 });
        await expect(access(marker)).rejects.toMatchObject({ code: 'ENOENT' });
      } finally {
        t.close();
      }
    },
  );

  it('keeps the path Git uses to open pack indexes relative to its private working directory', async () => {
    const t = await setup('sha256');
    const lease = await repositoryCache(t.d).open(t.input);
    try {
      const git = new Git(t.d, lease.home, t.input.signal);
      await git.init('sha256', lease.measure);
      const index = 'objects/pack/pack-' + t.revision + '.idx';
      const path = (await git.run(['rev-parse', '--git-path', index], 1024, { inRepo: true }))
        .toString()
        .trim();
      expect(resolve(lease.home, path)).toEqual(join(git.repo, index));
      expect(isAbsolute(path)).toBe(false);
      expect(path.length).toBeLessThan(120);
    } finally {
      await lease.close();
      t.close();
    }
  });
  it('refuses a substituted object directory and a denied root', async () => {
    const t = await setup();
    try {
      t.d.allowed = () => false;
      await expect(t.read('HEAD')).rejects.toMatchObject({ code: 'knowledge.location_missing' });
      t.d.allowed = () => true;
      const objects = join(t.meta, 'objects');
      const outside = join(t.root, 'outside');
      await rename(objects, outside);
      await symlink(outside, objects, process.platform === 'win32' ? 'junction' : 'dir');
      await expect(t.read('HEAD')).rejects.toMatchObject({ code: 'knowledge.repo_invalid' });
      expect(t.usage).toEqual({ held: 0, workspace: 0, cache: 0 });
    } finally {
      t.close();
    }
  });

  it('rejects a symbolic reference ancestor before looking up missing loose files', async () => {
    const t = await setup();
    try {
      const heads = join(t.meta, 'refs', 'heads');
      await rename(heads, join(t.root, 'original'));
      const outside = join(t.root, 'outside');
      await mkdir(outside);
      await symlink(outside, heads, process.platform === 'win32' ? 'junction' : 'dir');
      await expect(t.read('HEAD')).rejects.toMatchObject({ code: 'knowledge.repo_invalid' });
    } finally {
      t.close();
    }
  });
});

import { access, mkdir, readFile, rename, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migratedTestDb } from '../db/testing';
import { KodaError } from '../kernel';
import { gitFixture } from './testing';
import { repositoryCache } from './cache';

describe('L13 AC 19: cache is scoped per agent and item', () => {
  it('holds both roots, reserves both quotas and charges only published bytes', async () => {
    const kernel = migratedTestDb();
    try {
      const { d, input, usage } = await gitFixture(kernel, process.env);
      const cache = repositoryCache(d);
      const { agentId, itemId } = input;
      const lease = await cache.open(input);
      expect(cache.pathsHeldOpen(agentId)).toEqual(
        expect.arrayContaining([lease.cache, lease.home]),
      );
      await expect(cache.open(input)).rejects.toMatchObject({ code: 'knowledge.busy' });
      await expect(cache.remove(agentId, itemId)).rejects.toMatchObject({ code: 'knowledge.busy' });
      await mkdir(join(lease.home, 'repo'));
      await writeFile(join(lease.home, 'repo', 'head'), 'abc');
      await lease.measure();
      expect(usage).toEqual({ held: 3, workspace: 3, cache: 0 });
      await lease.publish();
      await lease.close();
      expect(usage).toEqual({ held: 0, workspace: 0, cache: 3 });
      expect(cache.pathsHeldOpen(agentId)).toEqual([]);
      expect(await readFile(join(lease.cache, 'head'), 'utf8')).toBe('abc');
      const second = await cache.open(input);
      await mkdir(join(second.home, 'repo'));
      await writeFile(join(second.home, 'repo', 'head'), 'x');
      await second.publish();
      await second.close();
      expect(usage).toEqual({ held: 0, workspace: 0, cache: 1 });
      await cache.remove(agentId, itemId);
      await cache.remove(agentId, itemId);
      expect(usage).toEqual({ held: 0, workspace: 0, cache: 0 });
      await expect(access(lease.cache)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      kernel.close();
    }
  });

  it('samples a Git symlink probe without entering it and rejects a probe left behind', async () => {
    const kernel = migratedTestDb();
    try {
      const { d, input, usage, root } = await gitFixture(kernel, process.env);
      const lease = await repositoryCache(d).open(input);
      const target = join(root, 'outside');
      const link = join(lease.home, 'repo', 'probe');
      await mkdir(join(lease.home, 'repo'));
      await mkdir(target);
      await writeFile(join(target, 'sentinel'), 'x'.repeat(8192));
      await symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir');
      await lease.measure('sample');
      expect(usage.held).toBeLessThan(8192);
      await expect(lease.measure()).rejects.toMatchObject({ code: 'storage.dir_unavailable' });
      await expect(lease.publish()).rejects.toMatchObject({ code: 'storage.dir_unavailable' });
      await unlink(link);
      await lease.measure();
      await lease.close();
      expect(usage).toEqual({ held: 0, workspace: 0, cache: 0 });
      expect((await readFile(join(target, 'sentinel'))).length).toBe(8192);
    } finally {
      kernel.close();
    }
  });

  it('releases a partially acquired reservation and leaves the prior cache untouched on denial', async () => {
    const kernel = migratedTestDb();
    try {
      const { d, input, usage } = await gitFixture(kernel, process.env);
      const cache = repositoryCache(d);
      const lease = await cache.open(input);
      await mkdir(lease.cache);
      await writeFile(join(lease.cache, 'prior'), 'old');
      d.quota.reserveWorkspace = () => {
        throw new KodaError('storage.workspace_full');
      };
      await writeFile(join(lease.home, 'pending'), 'x');
      await expect(lease.measure()).rejects.toMatchObject({ code: 'storage.workspace_full' });
      await lease.close();
      expect(usage).toEqual({ held: 0, workspace: 0, cache: 0 });
      expect(await readFile(join(lease.cache, 'prior'), 'utf8')).toBe('old');
      await expect(access(lease.home)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      kernel.close();
    }
  });

  it('refuses forged owner ids, symlinked cache ancestors and a swapped stage before deleting files', async () => {
    const kernel = migratedTestDb();
    try {
      const { d, input, root } = await gitFixture(kernel, process.env);
      const cache = repositoryCache(d);
      await expect(cache.open({ ...input, itemId: '../x' })).rejects.toMatchObject({
        code: 'knowledge.repo_invalid',
      });
      await expect(cache.remove('../agent', input.itemId)).rejects.toMatchObject({
        code: 'knowledge.repo_invalid',
      });
      const lease = await cache.open(input);
      const target = join(root, 'sentinel');
      await mkdir(target);
      await writeFile(join(target, 'keep'), 'x');
      await rename(lease.home, join(root, 'original'));
      await symlink(target, lease.home, process.platform === 'win32' ? 'junction' : 'dir');
      await expect(lease.close()).rejects.toMatchObject({ code: 'storage.dir_unavailable' });
      await rename(d.cacheRoot, join(root, 'movedCache'));
      await symlink(target, d.cacheRoot, process.platform === 'win32' ? 'junction' : 'dir');
      await expect(cache.remove(input.agentId, input.itemId)).rejects.toMatchObject({
        code: 'storage.dir_unavailable',
      });
      expect(await readFile(join(target, 'keep'), 'utf8')).toBe('x');
    } finally {
      kernel.close();
    }
  });

  it('completes a queued repository deletion after the agent row has already cascaded', async () => {
    const kernel = migratedTestDb();
    try {
      const { d, input } = await gitFixture(kernel, process.env);
      const cache = repositoryCache(d);
      const lease = await cache.open(input);
      await mkdir(join(lease.home, 'repo'));
      await writeFile(join(lease.home, 'repo', 'data'), 'abc');
      await lease.publish();
      await lease.close();
      d.quota.applyDelta = () => {
        throw new KodaError('agent.not_found');
      };
      await expect(cache.remove(input.agentId, input.itemId)).resolves.toBeUndefined();
      await expect(access(lease.cache)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      kernel.close();
    }
  });
});

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { it, expect, describe } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { setup, caller } from './fixture';
import { contract } from '@koda/contracts/rpc';

describe.each(['sha1', 'sha256'] as const)('%s missing checkout', (format) => {
  it('L20 §4.2: keep the existing branch and checkout identity, without recreating its links', async ({
    onTestFinished,
  }) => {
    const { api, p, repoId, t, git } = await setup(migratedTestDb(), format, onTestFinished);
    const { value: first } = await api.createWorktree({ repoId, from: { ref: 'main' } }, caller);
    const { root } = p.access.resolve(first.id);
    const sha = await git('rev-parse', 'refs/heads/' + first.branch);
    const input = { repoId, from: { missing: first.id } };
    expect(contract.code.createWorktree['~orpc'].inputSchema?.safeParse(input).success).toBe(true);
    expect(
      contract.code.createWorktree['~orpc'].inputSchema?.safeParse({ ...input, name: 'new' })
        .success,
    ).toBe(false);
    expect(first.displayPath).toBe('…/' + basename(root));
    expect(first.displayPath).not.toContain(t.dir);
    await expect(api.createWorktree(input, caller)).rejects.toMatchObject({
      code: 'worktree.name_taken',
    });
    await rename(root, join(t.dir, 'retired'));
    const { worktrees } = await api.getRepo({ repoId }, caller);
    expect(worktrees.find((w) => w.id === first.id)?.state).toBe('missing');
    const events = () =>
      t.db.conn
        .prepare("select count(*) from events where name='git.branch_created'")
        .pluck()
        .get();
    const count = events();
    const { value } = await api.createWorktree(input, caller);
    expect(value).toMatchObject({
      id: first.id,
      branch: first.branch,
      name: first.name,
      state: 'ready',
    });
    expect(p.access.resolve(value.id).root).toBe(root);
    expect(await readFile(join(root, 'a.md'), 'utf8')).toBe('base\n');
    expect(await git('rev-parse', 'refs/heads/' + first.branch)).toBe(sha);
    expect(events()).toBe(count);
    expect((await api.getRepo({ repoId }, caller)).worktrees).toHaveLength(2);
  });
  it('L20 §4.2: never overwrite an occupied path or create a replacement for the primary tree', async ({
    onTestFinished,
  }) => {
    const { api, p, repoId, t } = await setup(migratedTestDb(), format, onTestFinished);
    const make = (missing: string) => api.createWorktree({ repoId, from: { missing } }, caller);
    await expect(make(p.access.primary(repoId).worktreeId)).rejects.toMatchObject({
      code: 'worktree.primary',
    });
    const { value } = await api.createWorktree({ repoId, from: { ref: 'main' } }, caller);
    const { root } = p.access.resolve(value.id);
    await rename(root, join(t.dir, 'retired'));
    await api.getRepo({ repoId }, caller);
    await mkdir(root);
    const marker = join(root, 'sentinel.txt');
    await writeFile(marker, 'unchanged');
    await expect(make(value.id)).rejects.toMatchObject({ code: 'worktree.name_taken' });
    expect(await readFile(marker, 'utf8')).toBe('unchanged');
  });
});

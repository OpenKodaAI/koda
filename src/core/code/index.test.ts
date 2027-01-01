import { describe, expect, it, vi } from 'vitest';
import { migratedTestDb } from '../db/testing';
import { collect, commit, gitFixture, putBlob } from './testing';
import { createKnowledgeGit } from './index';

describe('L13 AC 19: public knowledge reader lifecycle', () => {
  it('rejects an unsafe URL or ref and a pre-cancelled sync before invoking Git', async () => {
    const kernel = migratedTestDb();
    try {
      const { d, input, controller } = await gitFixture(kernel, process.env);
      const run = vi.spyOn(d.workspace, 'exec');
      const reader = createKnowledgeGit(d);
      await expect(reader.read({ ...input, ref: '--upload-pack=x' })).rejects.toMatchObject({
        code: 'git.invalid_ref',
      });
      await expect(
        reader.read({ ...input, source: { url: 'file:///repo' } }),
      ).rejects.toMatchObject({ code: 'knowledge.repo_scheme' });
      await expect(
        reader.read({
          ...input,
          source: { url: 'https://public.invalid/repo', accountId: 'wrong' },
        }),
      ).rejects.toMatchObject({ code: 'integrations.account_expired' });
      controller.abort();
      await expect(reader.read(input)).rejects.toMatchObject({ name: 'AbortError' });
      expect(run).not.toHaveBeenCalled();
      expect(reader.pathsHeldOpen(input.agentId)).toEqual([]);
    } finally {
      kernel.close();
    }
  });

  it('reads loose objects, then reports a delta and releases a reader cancelled before iteration', async () => {
    const kernel = migratedTestDb();
    try {
      const t = await gitFixture(kernel, process.env);
      const { d, git, input, controller, usage } = t;
      await git.init('sha1', async () => {});
      const blob = await putBlob(git, 'local');
      const revision = await commit(git, ['100644 blob ' + blob + '\tfirst.md']);
      const reader = createKnowledgeGit(d);
      const first = await reader.read(input);
      expect(first.revision).toBe(revision);
      expect(await collect(first.files)).toEqual([
        { name: 'first.md', bytes: Buffer.from('local') },
      ]);
      const next = await commit(git, ['100644 blob ' + blob + '\tlater.md'], revision);
      const delta = await reader.read({ ...input, previous: revision });
      expect(delta.revision).toBe(next);
      expect(delta.removed).toEqual(['first.md']);
      expect(await collect(delta.files)).toEqual([
        { name: 'later.md', bytes: Buffer.from('local') },
      ]);
      const pending = await reader.read(input);
      expect(usage.held).toBeGreaterThan(0);
      controller.abort();
      await pending.files[Symbol.asyncIterator]().return?.();
      expect(reader.pathsHeldOpen(input.agentId)).toEqual([]);
      expect(usage).toEqual({ held: 0, workspace: 0, cache: 0 });
    } finally {
      kernel.close();
    }
  });
});

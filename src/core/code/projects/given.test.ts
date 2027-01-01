import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { caller, fixture, setup } from './fixture';
import type { TrustedCheckout } from './given';
import { createProjects } from './index';

/** Two computers with one project: what the desktop trusts, and what its host makes of it (R4907). */

const HASH = 'a'.repeat(64);
const INES = {
  ...{ id: 'gpr_01JF0000000000000000000000' as const, name: 'Ines', email: 'ines@example.org' },
  signing: 'none' as const,
};

async function host() {
  const t = migratedTestDb();
  const f = await fixture(t, 'sha1');
  const p = createProjects({ ...f.deps, given: true });
  onTestFinished(async () => {
    await p.close();
    t.close();
  });
  const place = (more: Partial<TrustedCheckout> = {}) => ({
    ...{ folder: f.root, project: f.root, gitConfigHash: HASH },
    ...more,
  });
  const repos = () => t.db.conn.prepare('select * from repos').all() as Record<string, unknown>[];
  return { ...f, t, p, place, repos };
}

describe('projects that a desktop gives to its host', () => {
  it('L24b §5.15: a checkout is known after its first run, and trusted with the approved Git', async () => {
    const { p, place, repos, t } = await host();
    const [first, second] = await Promise.all([
      p.given.register(place()),
      p.given.register(place()),
    ]);
    expect(second).toEqual(first);
    expect(repos()).toMatchObject([{ id: first.repoId, trust: 'trusted', git_config_hash: HASH }]);
    const signal = new AbortController().signal;
    await expect(p.access.authorizeSession(first.worktreeId, signal)).resolves.toMatchObject({
      repoId: first.repoId,
    });

    // The person approved another configuration than the one that is there.
    await p.given.register(place({ gitConfigHash: 'b'.repeat(64) }));
    await expect(p.access.authorizeSession(first.worktreeId, signal)).rejects.toMatchObject({
      code: 'code.git_config_changed',
    });
    expect(t.db.conn.prepare('select count(*) from repos').pluck().get()).toBe(1);
  });

  it('L24b §5.15: a checkout beside the main one is found, and nothing else is', async () => {
    const { p, place, git, t } = await host();
    const beside = join(t.dir, 'beside');
    const { worktreeId } = await p.given.register(place());
    await expect(p.given.register(place({ folder: beside }))).rejects.toMatchObject({
      code: 'code.worktree_not_found',
    });
    await git('worktree', 'add', '-b', 'side', '--', beside);
    const found = await p.given.register(place({ folder: beside }));
    expect(found.worktreeId).not.toBe(worktreeId);
    expect(p.access.resolve(found.worktreeId)).toMatchObject({ root: beside });
    for (const [project, code] of [
      [join(t.dir, 'nowhere'), 'code.path_denied'],
      ['/etc', 'code.path_denied'],
    ] as const)
      await expect(
        p.given.register(place({ project, folder: project })),
        project,
      ).rejects.toMatchObject({ code });
  });

  it('L24b §5.15: the author is the one of the bundle, never the one of another project', async () => {
    const { p, place, repos, t } = await host();
    await p.given.register(place({ profile: INES }));
    expect(repos()).toMatchObject([{ git_profile_id: INES.id }]);
    await p.given.register(place({ profile: { ...INES, name: 'Ines M.' } }));
    expect(t.db.conn.prepare('select author_name from git_profiles').pluck().all()).toEqual([
      'Ines M.',
    ]);
    await p.given.register(place());
    expect(repos()).toMatchObject([{ git_profile_id: null }]);
    const { repoId } = await p.given.register(place());
    // Without one, the user of Git on the host commits.
    const { value } = await p.service.updateProject({ repoId, gitProfileId: null }, caller);
    expect(value.gitProfileId).toBeUndefined();
    expect(p.trustedCheckout((await p.given.register(place())).worktreeId).profile).toBeUndefined();
  });

  it('L24b §5.15: the desktop says what the person trusts, and nothing of another project', async () => {
    const t = migratedTestDb();
    const s = await setup(t, 'sha1', onTestFinished);
    const { worktreeId } = s.p.access.primary(s.repoId);
    expect(s.p.trustedCheckout(worktreeId)).toEqual({
      ...{ folder: s.root, project: s.root, gitConfigHash: HASH },
    });
    s.grants.clear();
    expect(() => s.p.trustedCheckout(worktreeId)).toThrow('code.untrusted');
  });
});

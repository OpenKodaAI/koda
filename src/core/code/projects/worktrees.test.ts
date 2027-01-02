import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile, symlink, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it, expect, onTestFinished, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import { setup, fixture, caller } from './fixture';
import { createProjects } from './index';

describe.each(['sha1', 'sha256'] as const)('%s projects', (format) => {
  it('L20 AC 39: resolve a checkout only on its own target, before observing paths', async ({
    onTestFinished,
  }) => {
    const { deps, p, t, repoId } = await setup(migratedTestDb(), format, onTestFinished);
    const { worktreeId } = p.access.primary(repoId);
    const local = deps.workspace;
    const hostId = t.ids.next('hst');
    const allowed = vi.fn(deps.allowed);
    deps.allowed = allowed;
    const wrongTarget = () => {
      expect(() => p.access.resolve(worktreeId)).toThrow(
        expect.objectContaining({ code: 'code.path_denied' }),
      );
      expect(allowed).not.toHaveBeenCalled();
    };
    deps.workspace = { ...local, target: { kind: 'host', hostId } };
    wrongTarget();
    t.db.conn.prepare('update repos set host_id=? where id=?').run(hostId, repoId);
    deps.workspace = local;
    wrongTarget();
    deps.workspace = { ...local, target: { kind: 'host', hostId: t.ids.next('hst') } };
    wrongTarget();
    deps.workspace = { ...local, target: { kind: 'host', hostId } };
    expect(p.access.resolve(worktreeId)).toMatchObject({ hostId, repoId });
    expect(allowed).toHaveBeenCalled();
    expect(() => p.access.sessionTarget(worktreeId)).toThrow(
      expect.objectContaining({ code: 'code.untrusted' }),
    );
  });

  // A link stands for a disk that does not tell the two names apart, as those of macOS and Windows.
  it.skipIf(process.platform === 'win32')(
    'L20 §5.4, R5356: a folder that the disk writes in other letters is that folder, and no other',
    async ({ onTestFinished }) => {
      const { api, t, repoId, approve, deps } = await setup(
        migratedTestDb(),
        format,
        onTestFinished,
      );
      await approve();
      const trees = join(t.dir, 'trees');
      await mkdir(trees, { recursive: true });
      if (!existsSync(join(t.dir, 'Trees'))) await symlink(trees, join(t.dir, 'Trees'));
      await symlink(trees, join(t.dir, 'elsewhere'));
      const at = (name: string, issue: number) => {
        deps.worktreePath = join(t.dir, name);
        return api.createWorktree({ repoId, from: { issue } }, caller);
      };
      const { value } = await at('Trees', 1);
      const { path } = t.db.conn
        .prepare('select path from worktrees where id = ?')
        .get(value.id) as { path: string };
      expect(path.startsWith(trees + '/')).toBe(true);
      await expect(at('elsewhere', 2)).rejects.toMatchObject({ code: 'code.path_denied' });
    },
  );

  it('L20 AC 4 / L20 AC 5 / L20 AC 32 / L20 AC 39: issue branch, bounded includes, confined links, approved scripts and dirty removal', async ({
    onTestFinished,
  }) => {
    const { root, api, p, t, approve, scripts, repoId, deps } = await setup(
      migratedTestDb(),
      format,
      onTestFinished,
    );
    const outside = join(t.dir, 'outside');
    await writeFile(outside, 'outside');
    if (process.platform !== 'win32') await symlink(outside, join(root, 'alias'));
    await mkdir(join(root, 'modules'));
    await writeFile(join(root, 'share.txt'), 'shared');
    await writeFile(join(root, '.worktreeinclude'), '*.txt\n');
    const first = await api.createWorktree({ repoId, from: { issue: 21 } }, caller);
    expect(first.value).toMatchObject({ branch: 'koda/21-fix-this-case', warnings: ['offline'] });
    expect(scripts).toEqual([]);
    await approve();
    const { value } = await api.createWorktree({ repoId, from: { issue: 22 } }, caller);
    expect(value.setupState).toBe('failed');
    const worktreeId = value.id;
    const target = p.access.resolve(worktreeId).root;
    expect(await readFile(join(target, 'share.txt'), 'utf8')).toBe('shared');
    await expect(lstat(join(target, 'alias'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await deps.workspace.realpath(join(target, 'modules'))).toBe(join(root, 'modules'));
    await expect(api.removeWorktree({ worktreeId }, caller)).rejects.toMatchObject({
      code: 'worktree.dirty',
    });
    expect(scripts).toEqual(['setup']);
    await expect(
      api.removeWorktree({ worktreeId: p.access.primary(repoId).worktreeId, force: true }, caller),
    ).rejects.toMatchObject({ code: 'worktree.primary' });
    const cache = join(deps.runTempRoot, 'cache', worktreeId);
    await mkdir(cache, { recursive: true });
    await api.removeWorktree({ worktreeId, force: true }, caller);
    expect(scripts).toEqual(['setup', 'archive']);
    await expect(lstat(cache)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(outside, 'utf8')).toBe('outside');
  });
  it.each([false, true])(
    'L20 §5.4: a checkout is gone only when Git is done with its branch, also when that fails: %s',
    async (fails) => {
      const { api, deps, git, repoId, t } = await setup(migratedTestDb(), format, onTestFinished);
      const { value } = await api.createWorktree({ repoId, from: { issue: 22 } }, caller);
      const known = t.db.conn.prepare('select count(*) from worktrees where id=?').pluck();
      const seen: unknown[] = [];
      const { run } = deps.git;
      deps.git.run = async (input) => {
        if (input.argv[0] === 'branch' && input.argv[1] === '-d') {
          seen.push(known.get(value.id));
          if (fails) throw new KodaError('git.command_failed');
        }
        return run(input);
      };
      const removed = api.removeWorktree(
        { worktreeId: value.id, force: true, deleteBranch: true },
        caller,
      );
      if (fails) await expect(removed).rejects.toMatchObject({ code: 'git.command_failed' });
      else await removed;
      // Whoever hears that it is gone reads the project, and then nothing may write to it any more.
      expect(seen).toEqual([1]);
      expect(known.get(value.id)).toBe(0);
      expect(await git('branch', '--list', value.branch)).toBe(fails ? value.branch : '');
    },
  );
  it('L20 AC 40 / L20 AC 42: fork heads require the same host, exact commit and a fresh branch, with no default push', async ({
    onTestFinished,
  }) => {
    const { api, deps, git, repoId, t } = await setup(migratedTestDb(), format, onTestFinished);
    const headSha = await git('rev-parse', 'HEAD');
    await git('branch', 'release');
    const source = {
      source: 'fork' as const,
      branch: 'release',
      headSha,
      cloneUrl: 'https://other.invalid/p/repo.git',
    };
    deps.forge.pullSource = async () => source;
    const run = deps.git.run;
    let fetched = 0;
    deps.git.run = async (input) => {
      if (input.transfer?.direction === 'fetch') {
        fetched++;
        expect(input.transfer.remote).toBe(source.cloneUrl);
        await writeFile(join(input.cwd, '.git', 'FETCH_HEAD'), headSha + '\t\trelease\n');
        return { stdout: Buffer.alloc(0), exitCode: 0 };
      }
      return run(input);
    };
    const create = () => api.createWorktree({ repoId, from: { pull: 12 } }, caller);
    await expect(create()).rejects.toMatchObject({ code: 'git.url_refused' });
    expect(fetched).toBe(0);
    source.cloneUrl = 'https://bitbucket.org/contributor/repo.git';
    source.headSha = 'a'.repeat(headSha.length);
    await expect(create()).rejects.toMatchObject({ code: 'forge.pr_head_mismatch' });
    source.headSha = headSha;
    const { value } = await create();
    expect(value).toMatchObject({ branch: 'koda/pr-12', originPullHead: 'fork' });
    expect(await git('rev-parse', 'refs/heads/koda/pr-12')).toBe(headSha);
    await expect(
      api.push({ worktreeId: value.id, idempotencyKey: t.ids.ulid() }, caller),
    ).rejects.toMatchObject({ code: 'git.pr_from_fork' });
  });
  it('L20 AC 19 / L20 AC 39: serialize writers through async IO, and fork from the checkpoint snapshot', async ({
    onTestFinished,
  }) => {
    const { api, p, repoId, t, root } = await setup(migratedTestDb(), format, onTestFinished);
    const id = p.access.primary(repoId).worktreeId;
    const events: number[] = [];
    await Promise.all([
      p.access.withWriter(id, async () => {
        events.push(1);
        await writeFile(join(root, 'a.md'), 'modified');
        events.push(2);
      }),
      p.access.withWriter(id, async () => {
        events.push(3);
      }),
    ]);
    expect(events).toEqual([1, 2, 3]);
    const cp = await p.access.createCheckpoint(id, {
      sessionId: t.ids.next('ses'),
      label: 'run-start',
    });
    const fork = await p.access.forkCheckpoint(id, cp.ref, new AbortController().signal);
    expect(await readFile(join(p.access.resolve(fork.id).root, 'a.md'), 'utf8')).toBe('modified');
    await expect(api.removeProject({ repoId }, caller)).resolves.toMatchObject({
      value: { ok: true },
    });
    expect(await readFile(join(root, 'a.md'), 'utf8')).toBe('modified');
  });
});

describe.each(['sha1', 'sha256'] as const)('%s recovery', (format) => {
  it('L20 §5.4: an unconnected local repository can create a branch and worktree without a transport', async ({
    onTestFinished,
  }) => {
    const t = migratedTestDb();
    const { deps } = await fixture(t, format);
    const p = createProjects(deps);
    onTestFinished(async () => {
      await p.close();
      t.close();
    });
    const api = p.service;
    const repoId = (await api.addProject({ path: 'a'.repeat(22) }, caller)).value.id;
    const preview = await api.getRepo({ repoId, preview: true }, caller);
    await api.trustProject({ repoId, reviewHash: preview.preview?.reviewHash ?? '' }, caller);
    const run = deps.git.run;
    deps.git.run = (input) => {
      expect(input.transfer).toBeUndefined();
      return run(input);
    };
    const { value } = await api.createWorktree(
      { repoId, from: { ref: 'main' }, name: 'local' },
      caller,
    );
    expect(value.branch).toBe('koda/local');
    expect(p.access.resolve(value.id).root).toContain('local');
  });

  it('L20 AC 42: same-repo existing branch also receives a fresh PR branch and changed script approval stays inactive', async ({
    onTestFinished,
  }) => {
    const { api, deps, git, repoId, root, approve, scripts } = await setup(
      migratedTestDb(),
      format,
      onTestFinished,
    );
    await approve();
    await writeFile(join(root, '.koda/worktree.json'), JSON.stringify({ setup: ['another'] }));
    const headSha = await git('rev-parse', 'HEAD');
    deps.forge.pullSource = async () => ({ source: 'same-repo', branch: 'main', headSha });
    const run = deps.git.run;
    deps.git.run = async (input) => {
      if (input.transfer?.direction !== 'fetch') return run(input);
      await writeFile(join(root, '.git', 'FETCH_HEAD'), headSha + '\t\tmain\n');
      return { exitCode: 0, stdout: Buffer.alloc(0) };
    };
    const { value } = await api.createWorktree({ repoId, from: { pull: 45 } }, caller);
    expect(value).toMatchObject({ branch: 'koda/pr-45', originPullHead: 'same-repo' });
    await expect(
      api.runWorktreeScript({ worktreeId: value.id, kind: 'setup' }, caller),
    ).rejects.toMatchObject({ code: 'code.script_not_approved' });
    expect(scripts).toEqual([]);
  });

  it.each(['git.auth_failed', 'git.ssh_auth_failed'] as const)(
    'L20 §5.19 / R4087: after %s a worktree starts from the local branch, with a warning',
    async (code) => {
      const { api, repoId, deps } = await setup(migratedTestDb(), format, onTestFinished);
      const { run } = deps.git;
      deps.git.run = async (i) => {
        if (i.transfer) throw new KodaError(code);
        return run(i);
      };
      const { value } = await api.createWorktree({ repoId, from: { ref: 'main' } }, caller);
      expect(value).toMatchObject({ state: 'ready', warnings: ['offline'] });
    },
  );

  it('L20 §5.4: an oversized shared file stays behind and both warnings reach the result', async ({
    onTestFinished,
  }) => {
    const { api, repoId, p, root } = await setup(migratedTestDb(), format, onTestFinished);
    const file = join(root, 'large');
    const { truncate } = await import('node:fs/promises');
    await writeFile(file, '');
    await truncate(file, 200 * 1024 * 1024 + 1);
    await writeFile(join(root, '.worktreeinclude'), 'large\n');
    const { value } = await api.createWorktree({ repoId, from: { ref: 'main' } }, caller);
    expect(value).toMatchObject({ warnings: ['offline', 'copy_limit'] });
    await expect(lstat(join(p.access.resolve(value.id).root, 'large'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});

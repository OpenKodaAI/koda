import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../../db/testing';
import { caller } from './fixture';
import { agentProjects } from './agent-tools-fixture';

const project = agentProjects(migratedTestDb, seedToolRun);

describe.each(['sha1', 'sha256'] as const)('%s agent tools', (format) => {
  it('L08 AC 23 / L20 AC 1: read the real checkout without execute authority or network', async ({
    onTestFinished,
  }) => {
    const { p, ids, run, root, calls, git } = await project(format, onTestFinished);
    expect(p.gitTools.available(ids)).toBe(true);
    const head = await git('rev-parse', 'HEAD');
    await writeFile(join(root, 'a.md'), 'dirty\n');
    expect(await run({ kind: 'status' })).toContain('a.md');
    expect(await run({ kind: 'log', limit: 1, path: 'a.md' })).toContain(head);
    expect(await run({ kind: 'show', rev: 'HEAD' })).toContain('+base');
    expect(await run({ kind: 'diff', path: 'a.md', staged: false })).toContain('+dirty');
    expect(await run({ kind: 'diff', staged: true })).toBe('');
    expect(calls.some((a) => a.includes('pull') || a.includes('push') || a.includes('fetch'))).toBe(
      false,
    );
  });
  it('L08 AC 29 / L20 AC 22, 42: refuse invalid operands and implicit fork targets before Git', async ({
    onTestFinished,
  }) => {
    const { plan, calls, t, git, repoId, ctx } = await project(format, onTestFinished);
    for (const action of [
      { kind: 'show', rev: '--output=/tmp/x' },
      { kind: 'switch', name: '-x' },
      { kind: 'fetch', remote: 'ext::bad' },
      { kind: 'branch', name: 'foo', from: 'a:b' },
      { kind: 'diff', path: '../outside', staged: false },
      { kind: 'log', path: '.git/config', limit: 1 },
    ] as const)
      await expect(plan(action)).rejects.toMatchObject({ code: 'git.invalid_ref' });
    expect(calls).toHaveLength(0);
    const fork = join(t.dir, 'fork');
    await git('worktree', 'add', '-b', 'fork', fork, 'HEAD');
    const wid = t.ids.next('wtr');
    t.db.write(({ conn }) => {
      conn
        .prepare(
          "insert into worktrees(id,repo_id,name,path,branch,base_branch,origin_kind,origin_pull_number,origin_pull_head,is_primary,state,created_at,updated_at) values(?,?,'fork',?,'fork','main','pull',4,'fork',0,'ready',0,0)",
        )
        .run(wid, repoId, fork);
      conn.prepare('update conversations set worktree_id=?').run(wid);
    });
    ctx.root = fork;
    for (const target of [{}, { remote: 'origin' }, { branch: 'x' }])
      await expect(plan({ kind: 'push', force: false, ...target })).rejects.toMatchObject({
        code: 'git.pr_from_fork',
      });
    expect(calls).toHaveLength(0);
    const explicit = await plan({ kind: 'push', branch: 'topic', remote: 'another', force: false });
    expect(explicit.endpoint).toMatchObject({ host: 'other.invalid', port: 22 });
  });
  it.for(['paths', 'index', 'all'] as const)(
    'L08 AC 23 / L20 AC 6, 8: single index writer, %s commit and co-author under a checkout reservation',
    async (mode, { onTestFinished }) => {
      const { p, worktreeId, run, root, git } = await project(format, onTestFinished);
      const parent = await git('rev-parse', 'HEAD');
      await p.service.createGitProfile(
        {
          authorName: 'Profile Author',
          authorEmail: 'profile@example.invalid',
          label: 'Profile',
          provider: 'local',
          signing: { kind: 'none' },
        },
        caller,
      );
      await writeFile(join(root, 'a.md'), 'unrelated\n');
      await git('add', '--', 'a.md');
      await writeFile(join(root, 'literal[1].md'), 'selected\n');
      await writeFile(join(root, 'literal1.md'), 'other\n');
      await writeFile(join(root, 'a.md'), 'changed\n');
      const result = await p.access.withWriter(worktreeId, () =>
        run({
          kind: 'commit',
          message: 'Commit ' + mode,
          runHooks: mode !== 'index',
          ...(mode === 'paths'
            ? { paths: ['literal[1].md'] }
            : mode === 'all'
              ? { all: true }
              : {}),
        }),
      );
      const head = await git('rev-parse', 'HEAD');
      expect(result).toContain(head);
      expect(await git('show', '-s', '--format=%an <%ae>', 'HEAD')).toBe(
        'Profile Author <profile@example.invalid>',
      );
      expect(await git('config', '--get', 'user.email')).toBe('test@example.invalid');
      expect(await git('show', '-s', '--format=%B', 'HEAD')).toContain(
        'Co-authored-by: Ada (Koda) <ada@agents.koda.invalid>',
      );
      if (mode === 'index') expect(result).toContain('skipped');
      expect(await git('rev-parse', 'HEAD^')).toBe(parent);
      expect(await git('rev-list', '--count', 'HEAD')).toBe('2');
      expect(await git('diff', '--cached', '--name-only')).toBe(mode === 'paths' ? 'a.md' : '');
      expect(await git('ls-tree', '--name-only', 'HEAD')).toBe(
        mode === 'paths' ? 'a.md\nliteral[1].md' : 'a.md',
      );
      expect(await git('show', 'HEAD:a.md')).toBe(
        { paths: 'base', index: 'unrelated', all: 'changed' }[mode],
      );
      expect(await git('diff', '--name-only')).toBe(mode === 'all' ? '' : 'a.md');
    },
  );
  it('L08 AC 42: local branch, switch and stash stay inside the selected checkout', async ({
    onTestFinished,
  }) => {
    const { run, root, git } = await project(format, onTestFinished);
    await run({ kind: 'branch', name: 'side' });
    await run({ kind: 'switch', name: 'side' });
    expect(await git('branch', '--show-current')).toBe('side');
    await writeFile(join(root, 'a.md'), 'work\n');
    await run({ kind: 'stash', action: 'push' });
    expect(await git('diff')).toBe('');
    await run({ kind: 'stash', action: 'pop' });
    expect(await git('diff')).toContain('+work');
    await expect(run({ kind: 'stash', action: 'pop' })).rejects.toMatchObject({
      code: 'git.stash_not_found',
    });
  });
  it('L08 AC 23 / L20 AC 8: an editor save after staging never becomes part of the approved commit', async ({
    onTestFinished,
  }) => {
    const { deps, run, git, root, calls } = await project(format, onTestFinished);
    const head = await git('rev-parse', 'HEAD');
    const path = join(root, 'a.md');
    await writeFile(path, 'reviewed\n');
    const actual = deps.git.run;
    deps.git.run = async (invocation) => {
      const result = await actual(invocation);
      if (invocation.argv[0] === 'add') await writeFile(path, 'later edit\n');
      return result;
    };
    await expect(
      run({ kind: 'commit', message: 'selected', paths: ['a.md'], runHooks: true }),
    ).rejects.toMatchObject({ code: 'code.hash_stale' });
    expect(calls.some((args) => args.includes('commit'))).toBe(false);
    expect(await git('rev-parse', 'HEAD')).toBe(head);
    expect(await git('show', ':a.md')).toBe('reviewed');
    expect(await git('diff', '--', 'a.md')).toContain('+later edit');
  });
  it('L08 AC 23 / L20 AC 25: recheck staged content, trust and session before any mutation', async ({
    onTestFinished,
  }) => {
    const { plan, root, git, signal, calls, t, p, ids } = await project(format, onTestFinished);
    await writeFile(join(root, 'a.md'), 'before\n');
    await git('add', '--', 'a.md');
    const pending = await plan({ kind: 'commit', message: 'Prepared', runHooks: true });
    await writeFile(join(root, 'a.md'), 'after!\n');
    await git('add', '--', 'a.md');
    await expect(pending.perform(signal, () => {}, false)).rejects.toMatchObject({
      code: 'code.hash_stale',
    });
    expect(calls.some((a) => a.includes('commit'))).toBe(false);
    t.db.write(({ conn }) => conn.prepare("update runs set instruction_source='external'").run());
    expect(p.gitTools.available(ids)).toBe(false);
    await expect(plan({ kind: 'status' })).rejects.toMatchObject({ code: 'tool.unavailable' });
  });
  it('L08 AC 23, 42: reviewed programs require the sandbox and cannot fall back to an ordinary process', async ({
    onTestFinished,
  }) => {
    const { plan, git, root, signal, sandboxed } = await project(format, onTestFinished, {
      programs: true,
    });
    await writeFile(join(root, 'a.md'), 'new text\n');
    await git('add', '--', 'a.md');
    const commit = await plan({ kind: 'commit', message: 'with hooks', runHooks: true });
    expect(commit.runsCode).toBe(true);
    expect((await plan({ kind: 'commit', message: 'skip', runHooks: false })).runsCode).toBe(false);
    expect((await plan({ kind: 'pull' })).runsCode).toBe(true);
    await expect(commit.perform(signal, () => {}, false)).rejects.toMatchObject({
      code: 'guardrail.denied',
    });
    expect(sandboxed).toHaveLength(1);
    expect(await git('rev-list', '--count', 'HEAD')).toBe('1');
  });
  it('L08 AC 23 / L20 AC 3: no staging after work bytes change or checkout trust is revoked', async ({
    onTestFinished,
  }) => {
    const { grants, root, plan, calls, signal } = await project(format, onTestFinished);
    await writeFile(join(root, 'new.md'), 'before');
    const action = {
      kind: 'commit',
      message: 'selected',
      paths: ['new.md'],
      runHooks: true,
    } as const;
    const selected = await plan({ ...action, paths: [...action.paths] });
    await writeFile(join(root, 'new.md'), 'after!');
    await expect(selected.perform(signal, () => {}, false)).rejects.toMatchObject({
      code: 'code.hash_stale',
    });
    grants.clear();
    await expect(selected.perform(signal, () => {}, false)).rejects.toMatchObject({
      code: 'code.untrusted',
    });
    expect(calls.some((a) => a.includes('add') || a.includes('commit'))).toBe(false);
  });
});

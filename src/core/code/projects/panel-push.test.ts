import { join } from 'node:path';
import { onTestFinished, expect, it, vi } from 'vitest';
import { fixtureGit } from '../../../../test/fixtures/git';
import { migratedTestDb, seedToolRun } from '../../db/testing';
import { agentProjects } from './agent-tools-fixture';
import { caller } from './fixture';

const project = agentProjects(migratedTestDb, seedToolRun);

function watchPush(deps: Awaited<ReturnType<typeof project>>['deps']) {
  const pushed = vi.fn();
  onTestFinished(deps.domainBus.on('branch.pushed', pushed));
  return pushed;
}

it.each(['sha1', 'sha256'] as const)(
  'L20 §6: report a rejected %s panel push once and leave the diverged ref alone',
  async (format) => {
    const { root, git, t, d, p, worktreeId, peer, transfers, deps } = await project(
      format,
      onTestFinished,
    );
    const run = await fixtureGit(root);
    const bare = join(t.dir, 'remote.git');
    const offline = (...args: string[]) =>
      run('-c', 'protocol.allow=never', '-c', 'protocol.file.allow=always', ...args);
    await offline('init', '--bare', '--template=', '--object-format=' + format, bare);
    const other = await git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'other');
    await offline('push', '--', bare, other + ':refs/heads/main');
    await git('commit', '--allow-empty', '-m', 'local');
    const local = await git('rev-parse', 'HEAD');
    const refresh = vi.spyOn(deps.forge, 'refresh');
    const pushed = watchPush(deps);
    const exec = d.workspace.exec;
    d.workspace.exec = async (file, argv, opts) => {
      if (opts.env.GIT_ALLOW_PROTOCOL && argv.includes('push')) {
        // Keep the panel's real flags and refspec, but use only the disposable file transport.
        const args = argv.slice(argv.indexOf('push'));
        const dest = args.indexOf('--end-of-options') + 1;
        if (!dest || args[dest] !== 'origin') throw new Error('Unexpected push destination');
        args[dest] = bare;
        try {
          peer.response = await offline(...args);
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 1 && 'stdout' in error))
            throw error;
          peer.code = 1;
          peer.response = String(error.stdout);
        }
      }
      return exec(file, argv, opts);
    };
    const input = { worktreeId, idempotencyKey: t.ids.ulid() };
    const outcome = await Promise.resolve(p.service.push(input, caller)).catch(
      (error: unknown) => error,
    );
    expect(transfers).toHaveLength(1);
    expect(peer.code).toBe(1);
    expect(transfers[0]?.some((arg) => arg.startsWith('--force'))).toBe(false);
    expect(await git('rev-parse', 'HEAD')).toBe(local);
    expect((await offline('--git-dir=' + bare, 'rev-parse', 'refs/heads/main')).trim()).toBe(other);
    expect(pushed).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ code: 'git.rejected_non_fast_forward' });
    expect(peer.response).toMatch(/^!\tHEAD:refs\/heads\/main\t\[rejected\] \(non-fast-forward\)/m);
  },
);

it('L20 §6: distinguish an explicit refusal from an unknown result and a successful panel push', async () => {
  const { t, p, worktreeId, peer, transfers, deps } = await project('sha1', onTestFinished);
  const refresh = vi.spyOn(deps.forge, 'refresh');
  const pushed = watchPush(deps);
  const push = () => p.service.push({ worktreeId, idempotencyKey: t.ids.ulid() }, caller);
  peer.code = 1;
  peer.response = '!\tHEAD:refs/heads/main\t[rejected] (fetch first)\n';
  await expect(push()).rejects.toMatchObject({ code: 'git.rejected_non_fast_forward' });
  peer.response = '!\tHEAD:refs/heads/main\t[remote rejected] (pre-receive hook declined)\n';
  await expect(push()).rejects.toMatchObject({ code: 'git.not_pushed' });
  peer.response = '';
  await expect(push()).rejects.toMatchObject({ code: 'run.outcome_unknown' });
  peer.code = 128;
  await expect(push()).rejects.toMatchObject({ code: 'git.network' });
  expect(refresh).not.toHaveBeenCalled();
  expect(pushed).not.toHaveBeenCalled();
  peer.code = 0;
  await expect(push()).resolves.toMatchObject({ value: { ok: true, upstream: 'origin/main' } });
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(transfers).toHaveLength(5);
  expect(pushed).toHaveBeenCalledTimes(1);
  expect(pushed).toHaveBeenCalledWith(expect.objectContaining({ branch: 'main', worktreeId }));
});

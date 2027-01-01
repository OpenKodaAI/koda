import { describe, expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../../db/testing';
import { KodaError } from '../../kernel';
import { agentProjects } from './agent-tools-fixture';

const project = agentProjects(migratedTestDb, seedToolRun);

describe.each(['sha1', 'sha256'] as const)('%s agent tools', (format) => {
  it('L16 AC 18 / L20 AC 8: bind a push to its checkout, full HEAD and destination branch', async ({
    onTestFinished,
  }) => {
    const { plan, git, repoId, worktreeId } = await project(format, onTestFinished);
    const head = await git('rev-parse', 'HEAD');
    const push = await plan({ kind: 'push', branch: 'release/topic', force: false });
    expect(push.push).toEqual({ head, branch: 'release/topic', repoId, worktreeId });
    expect((await plan({ kind: 'fetch' })).push).toBeUndefined();
  });
  it('L08 AC 23 / L20 AC 8: classify the actual destination, lease a full ref and reconcile only exact remote results', async ({
    onTestFinished,
  }) => {
    const { run, git, plan, peer, transfers, signal } = await project(format, onTestFinished);
    const head = await git('rev-parse', 'HEAD');
    const push = { kind: 'push', branch: 'topic', force: false } as const;
    expect((await plan({ kind: 'push', force: false })).publish).toBe(true);
    await expect(plan({ kind: 'push', force: true })).rejects.toMatchObject({
      code: 'git.protected_branch',
    });
    expect((await plan(push)).publish).toBe(true);
    peer.protected = true;
    await expect(plan({ ...push, force: true })).rejects.toMatchObject({
      code: 'git.protected_branch',
    });
    peer.protected = false;
    expect((await plan(push)).publish).toBe(false);
    expect((await plan({ ...push, remote: 'public' })).publish).toBe(true);
    await git('update-ref', 'refs/remotes/origin/topic', 'HEAD');
    await run({ ...push, force: true, setUpstream: true });
    expect(transfers[0]).toEqual(
      expect.arrayContaining([
        '--set-upstream',
        '--force-with-lease=refs/heads/topic:' + head,
        'HEAD:refs/heads/topic',
      ]),
    );
    const pending = await plan(push);
    peer.response = head + '\trefs/heads/topic\n';
    expect(await pending.perform(signal, () => {}, true)).toContain(head);
    expect(transfers.map((a) => a.includes('push'))).toEqual([true, false]);
    expect(transfers[1]).toContain('ls-remote');
    peer.response = head + '\trefs/heads/private/refs/heads/topic\n';
    await expect(pending.perform(signal, () => {}, true)).rejects.toMatchObject({
      code: 'run.outcome_unknown',
    });
    expect(transfers.filter((a) => a.includes('push'))).toHaveLength(1);
    peer.response = '';
    peer.code = 128;
    await expect(run(push)).rejects.toMatchObject({ code: 'run.outcome_unknown' });
    expect(transfers.filter((a) => a.includes('push'))).toHaveLength(2);
  });
  it('L09 AC 27 / L20 AC 45: validate both hosts before transfers and re-evaluate after approval', async ({
    onTestFinished,
  }) => {
    const { run, plan, peer, transfers, signal } = await project(format, onTestFinished);
    const alt = { kind: 'fetch', remote: 'another' } as const;
    const pending = await plan(alt);
    expect(pending.endpoint).toMatchObject({ host: 'other.invalid', port: 22 });
    peer.allowed = false;
    await expect(pending.perform(signal, () => {}, false)).rejects.toMatchObject({
      code: 'guardrail.denied',
    });
    await expect(run({ kind: 'push', branch: 'topic', force: false })).rejects.toMatchObject({
      code: 'guardrail.denied',
    });
    expect(peer.lookups).toBe(0);
    expect(transfers).toHaveLength(0);
    peer.allowed = true;
    await run(alt);
    await run({ kind: 'pull' });
    expect(transfers[0]).toContain('another');
    expect(transfers[1]).toEqual(
      expect.arrayContaining(['pull', '--ff-only', 'origin', 'refs/heads/main']),
    );
    const pull = await plan({ kind: 'pull' });
    await expect(
      pull.perform(
        signal,
        () => {
          throw new KodaError('guardrail.denied');
        },
        false,
      ),
    ).rejects.toMatchObject({ code: 'guardrail.denied' });
    expect(transfers).toHaveLength(2);
  });
  it('L09 AC 27 / L20 AC 8: failed protection queries, expired observations and a moving HEAD do not reuse authority', async ({
    onTestFinished,
  }) => {
    const { plan, peer, deps, signal, transfers, d, git } = await project(format, onTestFinished);
    const action = { kind: 'push', branch: 'topic', force: false } as const;
    peer.protected = false;
    const feature = await plan(action);
    expect(feature.publish).toBe(false);
    peer.protected = undefined;
    await expect(feature.perform(signal, () => {}, false)).rejects.toMatchObject({
      code: 'code.hash_stale',
    });
    deps.protectedBranch = async () => {
      throw new KodaError('git.network');
    };
    const pending = await plan(action);
    expect(pending.publish).toBe(true);
    const grant = d.authorize;
    d.authorize = async (request) => {
      await git('commit', '--allow-empty', '-m', 'moved');
      return grant(request);
    };
    await expect(pending.perform(signal, () => {}, false)).rejects.toMatchObject({
      code: 'code.hash_stale',
    });
    expect(transfers).toHaveLength(0);
  });
  it('L20 AC 8: a fetch cannot renew an approved force lease and an explicit rejection is a known failure', async ({
    onTestFinished,
  }) => {
    const { peer, git, plan, run, signal, transfers } = await project(format, onTestFinished);
    const action = { kind: 'push', branch: 'feature', force: true } as const;
    peer.protected = false;
    await git('update-ref', 'refs/remotes/origin/feature', 'HEAD');
    await git('commit', '--allow-empty', '-m', 'new');
    const force = await plan(action);
    await git('update-ref', 'refs/remotes/origin/feature', 'HEAD');
    await expect(force.perform(signal, () => {}, false)).rejects.toMatchObject({
      code: 'code.hash_stale',
    });
    expect(transfers).toHaveLength(0);
    peer.response = '!\tHEAD:refs/heads/feature\t[rejected] (non-fast-forward)\n';
    peer.code = 1;
    await expect(run(action)).rejects.toMatchObject({ code: 'git.rejected_non_fast_forward' });
    expect(transfers).toHaveLength(1);
  });
  it('L20 AC 8: cached protection for the fetch URL cannot lower risk at a separate push URL', async ({
    onTestFinished,
  }) => {
    const { plan, peer, transfers } = await project(format, onTestFinished, {
      separatePushUrl: true,
    });
    peer.protected = false;
    const operation = await plan({ kind: 'push', branch: 'topic', force: false });
    expect(operation.endpoint).toMatchObject({ host: 'forge.invalid', separatePushUrl: true });
    expect(operation.publish).toBe(true);
    expect(peer.lookups).toBe(0);
    expect(transfers).toHaveLength(0);
  });
  it('L20 AC 7, 45: the project account does not follow a named alternate remote on the same host', async ({
    onTestFinished,
  }) => {
    const { deps, run, transfers, t, d, plan, signal } = await project(format, onTestFinished);
    const id = t.ids.next('acc');
    deps.forge.status = () => ({ state: 'ok', account: { id } });
    const accounts: (string | undefined)[] = [];
    d.authorize = async ({ accountId }) => {
      accounts.push(accountId);
      throw new KodaError('git.auth_failed');
    };
    await expect(run({ kind: 'fetch', remote: 'public' })).rejects.toMatchObject({
      code: 'git.auth_failed',
    });
    await expect(run({ kind: 'fetch' })).rejects.toMatchObject({ code: 'git.auth_failed' });
    expect(accounts).toEqual([undefined, id]);
    const before = await plan({ kind: 'fetch' });
    expect(before.accountId).toBe(id);
    expect((await plan({ kind: 'fetch', remote: 'public' })).accountId).toBeUndefined();
    expect((await plan({ kind: 'fetch', remote: 'another' })).accountId).toBeUndefined();
    deps.forge.status = () => ({ state: 'no-account' });
    await expect(before.perform(signal, () => {}, false)).rejects.toMatchObject({
      code: 'code.hash_stale',
    });
    expect(accounts).toHaveLength(2);
    expect(transfers).toHaveLength(0);
  });
});

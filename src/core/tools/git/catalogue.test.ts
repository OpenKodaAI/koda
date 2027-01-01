import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { gitScenario, signal } from './catalogue-fixture';

const setup = gitScenario(migratedTestDb);

const names = [
  'git_status',
  'git_diff',
  'git_log',
  'git_show',
  'git_branch',
  'git_switch',
  'git_stash',
  'git_commit',
  'git_fetch',
  'git_pull',
  'git_push',
];
describe('Native Git tools', () => {
  it('L08 AC 1, 6: register all eleven definitions and limit discovery to coding sessions', async () => {
    const h = setup();
    const visible = ['read', 'write', 'network', 'delete', 'execute', 'publish'] as const;
    const ctx = { sessionId: h.sessionId, agentId: h.agentId, runId: h.runId, tainted: false };
    const definitions = () =>
      h.registry.definitionsFor(h.runId, visible).filter((d) => d.group === 'git');
    const selection = h.registry.sessionSelection(ctx);
    const chosen = () => selection().filter((d) => d.group === 'git');
    expect(
      definitions()
        .map((d) => d.name)
        .sort(),
    ).toEqual([...names].sort());
    expect(chosen()).toHaveLength(11);
    expect(h.registry.discover(ctx).filter((d) => d.group === 'git' && d.deferred)).toHaveLength(0);
    expect(h.registry.spec('git_push')?.listedClasses).toEqual([
      'write',
      'network',
      'delete',
      'publish',
    ]);
    h.data.enabled = false;
    expect(definitions()).toHaveLength(0);
    expect(chosen()).toHaveLength(0);
    expect((await h.run('git_status')).errorCode).toBe('tool.unavailable');
    expect(h.data.plans).toHaveLength(0);
  });
  it('L08 AC 23, 29: strict inputs fail before preparation, defaults never become executable options', async () => {
    const h = setup();
    for (const [tool, args] of [
      ['git_show', {}],
      ['git_status', { cwd: '/tmp' }],
      ['git_commit', { message: 'x', paths: ['a'], all: true }],
      ['git_stash', { action: 'drop' }],
      ['git_log', { limit: 201 }],
      ['git_log', { limit: 0 }],
      ['git_fetch', { repoId: 'other' }],
      ['git_push', { force: 1 }],
    ] as const)
      expect((await h.run(tool, args)).errorCode).toBe('tool.invalid_input');
    expect((await h.run('git_commit', { message: 'secret://example' })).errorCode).toBe(
      'tool.secret_ref_not_accepted',
    );
    expect(h.data.plans).toHaveLength(0);
    expect((await h.run('git_log', { path: 'named' })).errorCode).toBeNull();
    expect(h.data.plans.at(-1)).toMatchObject({ kind: 'log', limit: 20, path: 'named' });
    expect(h.guard.inputs.at(-1)?.facts?.paths).toEqual([
      { path: join(h.scopes.root, 'named'), access: 'read' },
    ]);
    expect(h.taint.untrusted.at(-1)?.source).toBe('git_log');
    await h.run('git_branch', { name: 'side', from: 'HEAD' });
    expect(h.guard.inputs.at(-1)?.facts?.paths).toEqual([]);
    await h.run('git_commit', { message: 'test' });
    expect(h.data.plans.at(-1)).toMatchObject({ kind: 'commit', runHooks: true });
  });
  it('L08 AC 20, 23, 42: evaluate actual permissions and process classes, with one-use answers for hook skips', async () => {
    const h = setup();
    h.data.ask = true;
    const call = h.call('git_commit', { message: 'test', run_hooks: false });
    const task = h.pipeline.run(call, signal);
    const duplicate = h.pipeline.run(call, signal);
    await expect(
      h.pipeline.run({ ...call, args: { message: 'different' } }, signal),
    ).rejects.toMatchObject({ code: 'run.invalid_transition' });
    await h.answer();
    expect(await task).toEqual(await duplicate);
    expect(h.data.effects).toBe(1);
    expect(h.guard.inputs.at(-1)?.facts?.git).toMatchObject({ skipHooks: true });
    expect(h.guard.inputs.at(-1)?.classes).toEqual(['write']);
    await h.pipeline.run(call, signal);
    expect(h.data.effects).toBe(1);
    h.data.ask = false;
    h.data.runsCode = true;
    for (const [tool, args] of [
      ['git_commit', { message: 'with hooks' }],
      ['git_pull', {}],
      ['git_stash', { action: 'pop' }],
    ] as const) {
      const next = h.call(tool, args);
      expect((await h.pipeline.run(next, signal)).status).toBe('done');
      expect(h.guard.inputs.at(-1)?.classes).toContain('execute');
      expect(h.row(next.stepId)?.unknown_class).toBe(1);
    }
  });
  it('L09 AC 27 / L08 AC 23: recheck scoped host permission with the exact port and policy classes', async () => {
    const h = setup();
    h.data.publish = true;
    h.data.allowed = false;
    const denied = await h.run('git_push', { force: true, set_upstream: true });
    expect(denied.errorCode).toBe('guardrail.denied');
    expect(h.data.effects).toBe(0);
    expect(h.allowHost).toHaveBeenCalledWith({
      runId: h.runId,
      agentId: h.agentId,
      host: 'forge.invalid',
      port: 8443,
    });
    expect(h.guard.inputs.at(-1)?.classes).toEqual(
      expect.arrayContaining(['write', 'network', 'delete', 'publish']),
    );
    expect(h.guard.inputs.at(-1)?.facts).toMatchObject({
      urls: ['https://forge.invalid:8443/'],
      git: { force: true },
    });
    expect(h.data.plans.at(-1)).toMatchObject({ kind: 'push', setUpstream: true });
    h.data.deny = true;
    h.data.allowed = true;
    expect((await h.run('git_fetch')).status).toBe('denied');
    expect(h.data.effects).toBe(0);
  });
  it('L08 AC 21 / L20 AC 8: reconcile an uncertain feature push once with the same approved binding', async () => {
    const h = setup();
    const call = h.call('git_push', { branch: 'feature' });
    h.data.unknown = true;
    expect((await h.pipeline.run(call, signal)).status).toBe('unknown');
    expect(h.guard.inputs[0]?.classes).toEqual(expect.arrayContaining(['write', 'network']));
    expect(h.guard.inputs[0]?.classes).not.toContain('publish');
    expect(h.row(call.stepId)?.unknown_class).toBe(1);
    expect(h.approvals.raised[0]?.options).toEqual(['happened', 'run_again', 'skip']);
    expect(h.pipeline.replayArgs(call.stepId)).toMatchObject({
      kind: 'ok',
      binding: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect((await h.pipeline.run(call, signal)).status).toBe('unknown');
    h.data.changed = true;
    expect((await h.pipeline.runAgain(call, signal)).status).toBe('unknown');
    h.data.changed = false;
    expect((await h.pipeline.runAgain(call, signal)).status).toBe('done');
    expect(h.data.effects).toBe(1);
    expect(h.data.retries).toEqual([false, true]);
  });
  it('L08 AC 21 / L20 AC 25: changed approvals and expired approvals with stale replay data cannot dispatch', async () => {
    const h = setup();
    h.data.ask = true;
    const call = h.call('git_commit', { message: 'review me' });
    const task = h.pipeline.run(call, signal);
    await vi.waitFor(() => expect(h.approvals.raised).toHaveLength(1));
    const exact = h.pipeline.replayArgs(call.stepId);
    if (exact.kind !== 'ok') throw new Error('missing binding');
    h.data.changed = true;
    await h.answer();
    expect((await task).errorCode).toBe('code.hash_stale');
    const next = h.call('git_commit', call.args);
    const retry = { from: call.stepId, stepId: next.stepId, binding: exact.binding };
    expect((await h.pipeline.run({ ...next, retry }, signal)).errorCode).toBe('code.hash_stale');
    expect(h.data.effects).toBe(0);
  });
});

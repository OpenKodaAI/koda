import { expect, it, vi } from 'vitest';
import type { ToolClass } from '@koda/contracts/entities/tool';
import { migratedTestDb } from '../../db/testing';
import { forgeScenario, creation, signal } from './catalogue-fixture';

const expected: Record<string, ToolClass[]> = {
  pr_list: ['read', 'network'],
  pr_get: ['read', 'network'],
  pr_diff: ['read', 'network'],
  pr_create: ['network', 'send'],
  pr_comment: ['network', 'send'],
  pr_review: ['network', 'send'],
  pr_reply: ['network', 'send'],
  pr_merge: ['network', 'publish'],
  ci_list: ['read', 'network'],
  ci_logs: ['read', 'network'],
  ci_rerun: ['network', 'write'],
  ci_cancel: ['network', 'write'],
  ci_dispatch: ['network', 'execute', 'publish'],
  issue_list: ['read', 'network'],
  issue_get: ['read', 'network'],
  issue_create: ['network', 'send'],
  issue_comment: ['network', 'send'],
  issue_close: ['network', 'write'],
};
it('L08 AC 1, 6 / R3035: expose every forge definition in a signed coding session, narrow by permission and flags', () => {
  const h = forgeScenario(migratedTestDb());
  expect(
    h
      .definitions()
      .map((d) => d.name)
      .sort(),
  ).toEqual(Object.keys(expected).sort());
  for (const d of h.definitions()) {
    const spec = h.registry.spec(d.name);
    if (!spec) throw new Error('Missing forge definition');
    expect(spec.classes).toEqual(expected[d.name]);
    expect(spec.taints).toBe(expected[d.name]?.includes('read'));
    expect(spec.concurrency).toBe(expected[d.name]?.includes('read') ? 'parallel' : 'serial');
    expect(spec.timeout).toEqual({ defaultMs: 60000, maxMs: 300000 });
    expect(spec.deferred).toBe(false);
  }
  expect(h.definitions(['network', 'read'])).toHaveLength(7);
  expect(h.definitions(['read'])).toHaveLength(0);
  expect(h.definitions(['read', 'write', 'network', 'execute'])).toHaveLength(10);
  h.grant.access = 'read';
  expect(h.definitions()).toHaveLength(7);
  h.grant.access = 'write';
  for (const key of ['linked', 'member', 'connected', 'grant'] as const) {
    h.options[key] = false;
    expect(h.definitions()).toHaveLength(0);
    h.options[key] = true;
  }
  expect(h.send).not.toHaveBeenCalled();
});
it('L08 AC 2: strict input validation before preparing a checkout, including paired line positions', async () => {
  const h = forgeScenario(migratedTestDb());
  for (const [name, args] of [
    ['pr_list', { state: 'done' }],
    ['pr_diff', { number: -1 }],
    ['pr_create', { ...creation, accountId: 'different' }],
    ['pr_create', { ...creation, draft: 1 }],
    ['pr_comment', { number: 1, body: 'x', line: 1 }],
    ['pr_comment', { number: 1, body: 'x', path: 'a' }],
    ['pr_reply', { thread_id: 'x', number: 3, body: 'x' }],
    ['pr_review', { number: 1, event: 'approve', body: '', notes: ['1'] }],
    ['pr_merge', { number: 3, deleteBranch: true }],
    ['pr_get', { number: 3, repoId: 'different' }],
    ['ci_list', { ref: 1 }],
    ['ci_logs', { pipeline_id: '../4' }],
    ['ci_dispatch', { ref: 'topic', workflow: 'w', inputs: { x: { a: 1 } } }],
    ['ci_rerun', { pipeline_id: '1', failed_only: 'yes' }],
    ['ci_cancel', { pipeline_id: '' }],
    ['issue_get', { number: 0 }],
    ['issue_create', { title: 'x', body: '', labels: [1] }],
    ['issue_list', { state: 'draft' }],
    ['issue_comment', { number: 1, body: '' }],
    ['issue_close', { number: '1' }],
  ] as const)
    expect((await h.run(name, args)).errorCode, name).toBe('tool.invalid_input');
  expect(h.send).not.toHaveBeenCalled();
  expect(h.git.prepareForge).not.toHaveBeenCalled();
  expect(h.registry.spec('pr_merge')?.input.parse({ number: 1 })).toEqual({
    number: 1,
    method: 'squash',
  });
  expect(h.registry.spec('ci_rerun')?.input.parse({ pipeline_id: '1' })).toEqual({
    pipeline_id: '1',
    failed_only: true,
  });
});
it('L08 §5.5 / R3036: store scoped blocks and taint on the producing call, record the selected account', async () => {
  const h = forgeScenario(migratedTestDb());
  for (const [name, args, marker] of [
    ['issue_list', {}, { type: 'issue', number: 3 }],
    ['ci_list', {}, { type: 'ci', pipelineId: '4' }],
    ['pr_create', creation, { type: 'pull-request', number: 3 }],
  ] as const) {
    const call = h.call(name, args);
    const result = await h.pipeline.run(call, signal);
    expect(result.status).toBe('done');
    const blocks = [{ ...marker, repoId: h.repoId }];
    expect(result.blocks).toEqual(blocks);
    expect(h.record.mock.calls.at(-1)?.slice(1)).toMatchObject([{ stepId: call.stepId }, blocks]);
    if (name === 'pr_create') {
      expect(result.modelResult).not.toContain('Ready');
      expect(result.modelResult).not.toContain('<untrusted_content');
    } else {
      expect(result.modelResult).toContain('<untrusted_content');
      expect(h.taint.untrusted.at(-1)?.source).toBe(name);
      const replay = await h.pipeline.run(call, signal);
      expect(replay.modelResult).toContain('source="' + name + '"');
      expect(h.record.mock.calls.filter(([_, c]) => c.stepId === call.stepId)).toHaveLength(1);
    }
    expect(h.row(call.stepId)?.integration_account_id).toBe(h.target.accountId);
  }
  expect(h.writes).toEqual([{ ...creation, draft: true }]);
});
it('L08 §5.10 / R3035: concurrent delivery cannot multiply decisions or switch accounts during a decision or its Retry', async () => {
  const h = forgeScenario(migratedTestDb());
  h.options.ask = true;
  const call = h.call('pr_create', creation);
  const first = h.pipeline.run(call, signal);
  const second = h.pipeline.run(call, signal);
  await vi.waitFor(() => expect(h.approvals.raised).toHaveLength(1));
  expect(h.send).not.toHaveBeenCalled();
  const approval = h.approvals.raised[0]!;
  expect(approval.options).toEqual(['allow-once', 'deny']);
  const sealed = h.pipeline.replayArgs(call.stepId);
  if (sealed.kind !== 'ok') throw new Error('Missing replay binding');
  h.target.accountId = h.another;
  h.approvals.answer(approval.approvalId, 'allow-once');
  // This step already belongs to the original account. Its live authority fails first.
  expect((await first).errorCode).toBe('guardrail.denied');
  expect((await second).errorCode).toBe('guardrail.denied');
  const next = h.call('pr_create', creation);
  const retry = { from: call.stepId, stepId: next.stepId, binding: sealed.binding };
  expect((await h.pipeline.run({ ...next, retry }, signal)).errorCode).toBe('code.hash_stale');
  expect(h.send).not.toHaveBeenCalled();
});
it('L08 §5.10 / R3035: one original account can dispatch once through the same concurrent approval', async () => {
  const h = forgeScenario(migratedTestDb());
  h.options.ask = true;
  const call = h.call('pr_create', creation);
  const first = h.pipeline.run(call, signal);
  const second = h.pipeline.run(call, signal);
  await vi.waitFor(() => expect(h.approvals.raised).toHaveLength(1));
  expect(h.writes).toHaveLength(0);
  h.approvals.answer(h.approvals.raised[0]!.approvalId, 'allow-once');
  expect((await first).status).toBe('done');
  expect((await second).status).toBe('done');
  expect(h.writes).toEqual([{ ...creation, draft: true }]);
  expect(h.record).toHaveBeenCalledTimes(1);
});
it('L08 §4.1 / R3033: a lost response and a replay do not add a second workflow dispatch', async () => {
  const h = forgeScenario(migratedTestDb());
  h.options.lost = true;
  const call = h.call('ci_dispatch', { workflow: 'build.yml', ref: 'topic' });
  expect((await h.pipeline.run(call, signal)).status).toBe('unknown');
  expect((await h.pipeline.run(call, signal)).status).toBe('unknown');
  expect((await h.pipeline.runAgain(call, signal)).status).toBe('unknown');
  expect(h.writes).toHaveLength(1);
  expect(h.row(call.stepId)?.unknown_class).toBe(1);
  expect(h.guard.inputs[0]?.classes).toEqual(
    expect.arrayContaining(['network', 'publish', 'execute']),
  );
});
it('L08 §5.3 / R3035: prevent a denied or cancelled request from changing a provider', async () => {
  const h = forgeScenario(migratedTestDb());
  h.options.approved = false;
  expect((await h.run('pr_create', creation)).status).toBe('denied');
  expect(h.send).not.toHaveBeenCalled();
  h.options.approved = true;
  h.options.killAfterRead = true;
  expect((await h.run('pr_create', creation)).status).not.toBe('done');
  expect(h.writes).toHaveLength(0);
});

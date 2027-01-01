import { expect, it, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { gitScenario, signal } from './catalogue-fixture';

const setup = gitScenario(migratedTestDb);

it('L08 AC 3, 21: a crash after Git accepts a push cannot issue a second push on recovery', async () => {
  const h = setup();
  const request = h.call('git_push', { branch: 'working' });
  const crash = vi.spyOn(h.faults, 'hit').mockImplementation((point) => {
    if (point === 'tool.beforeFinished') throw new Error('lost receipt');
  });
  await expect(h.pipeline.run(request, signal)).rejects.toThrow('lost receipt');
  crash.mockRestore();
  expect(h.data.effects).toBe(1);
  expect(h.pipeline.recoverInterrupted()).toEqual([{ stepId: request.stepId, status: 'unknown' }]);
  expect(h.data.retries).toEqual([false]);
  expect((await h.pipeline.runAgain(request, signal)).status).toBe('done');
  expect(h.data.retries).toEqual([false, true]);
  expect(h.data.effects).toBe(1);
});

it('L08 AC 46: an override or tool revocation during approval cannot reuse a previous decision', async () => {
  const h = setup();
  h.data.ask = true;
  const call = h.call('git_commit', { message: 'pending' });
  const task = h.pipeline.run(call, signal);
  await vi.waitFor(() => expect(h.approvals.raised).toHaveLength(1));
  h.covered.overlays.set('git_commit', { enabled: '0' });
  await h.answer();
  expect((await task).errorCode).toBe('tool.unavailable');
  expect(h.data.effects).toBe(0);
});

it('L08 AC 23, 46: an owner checks live policy, availability and the kill switch before its effect', async () => {
  const h = setup();
  h.data.beforeEffect = () => {
    h.data.deny = true;
  };
  expect((await h.run('git_pull')).errorCode).toBe('guardrail.denied');
  h.data.deny = false;
  h.data.beforeEffect = () => {
    h.data.enabled = false;
  };
  expect((await h.run('git_pull')).errorCode).toBe('tool.unavailable');
  h.data.enabled = true;
  h.data.beforeEffect = () => {
    h.kill.engaged = true;
  };
  expect((await h.run('git_pull')).errorCode).toBe('guardrail.killed');
  expect(h.data.effects).toBe(0);
});

it('L08 AC 18, 23: link a transfer to the selected HTTPS account and emit that id on completion', async () => {
  const h = setup();
  const call = h.call('git_fetch', {});
  expect((await h.pipeline.run(call, signal)).status).toBe('done');
  expect(h.row(call.stepId)).toMatchObject({ integration_account_id: h.data.accountId });
  expect(h.session.events(h.sessionId).at(-1)?.payload).toMatchObject({
    integrationAccountId: h.data.accountId,
  });
  const local = h.call('git_status', {});
  await h.pipeline.run(local, signal);
  expect(h.row(local.stepId)).toMatchObject({ integration_account_id: null });
});

it('L08 AC 22: resume an approved Git call with sealed arguments and restrict its receipt to the same caller', async () => {
  const h = setup();
  h.data.ask = true;
  const call = h.call('git_commit', { message: 'sealed input' });
  const first = new AbortController();
  const task = h.pipeline.run(call, first.signal);
  await vi.waitFor(() => expect(h.approvals.raised).toHaveLength(1));
  first.abort('quit');
  expect((await task).status).toBe('awaiting_approval');
  expect(h.pipeline.recoverInterrupted()).toEqual([]);
  const resumed = h.pipeline.run({ ...call, args: { truncated: true } }, signal);
  await h.answer();
  expect((await resumed).status).toBe('done');
  expect(h.data.plans.at(-1)).toMatchObject({ kind: 'commit', message: 'sealed input' });
  expect(h.data.effects).toBe(1);
  await expect(
    h.pipeline.run({ ...call, agentId: h.ids.next('agt') }, signal),
  ).rejects.toMatchObject({ code: 'run.invalid_transition' });
  await expect(h.pipeline.run({ ...call, toolName: 'read_file' }, signal)).rejects.toMatchObject({
    code: 'run.invalid_transition',
  });
  expect(h.data.effects).toBe(1);
});

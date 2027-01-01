import { expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import { forgeScenario, creation, signal } from './catalogue-fixture';

it('L16 AC 7 / R3035: policy lookup allows a first call and rechecks the exact prior owner and account', async () => {
  const h = forgeScenario(migratedTestDb());
  const call = h.call('pr_list', {});
  const run = {
    runId: h.runId,
    rootRunId: h.runId,
    sessionId: h.sessionId,
    agentId: h.agentId,
    unattended: false,
    principal: 'local-desktop',
    instructionSource: 'owner' as const,
    conversationMode: 'ask' as const,
    agentMode: 'full-access' as const,
    agentMacValid: true,
    delegationCap: null,
    originModeCap: null,
    runtime: 'native',
    hostId: null,
    flags: { send: true, spend: false, delete: false, publish: true },
    restrictToOutputDir: false,
    outputDir: '/out',
    extraDirs: [],
    worktree: '/project',
    repoRoot: '/project',
    tempDir: null,
  };
  const lookup = h.registry.spec('pr_list')!.integration!;
  const original = h.target.accountId;
  expect(lookup({}, run, call.stepId)?.grant).toMatchObject({ access: 'write' });
  expect((await h.pipeline.run(call, signal)).status).toBe('done');
  expect(lookup({}, run, call.stepId)?.grant).toMatchObject({ access: 'write' });
  h.target.accountId = h.another;
  expect(lookup({}, run, call.stepId)).toBeNull();
  expect(lookup({}, run, h.t.ids.next('stp'))?.grant).toMatchObject({ access: 'write' });
  h.target.accountId = original;
  expect(lookup({}, { ...run, runId: h.t.ids.next('run') }, call.stepId)).toBeNull();
  expect(h.registry.spec('issue_list')!.integration!({}, run, call.stepId)).toBeNull();
  expect(lookup({}, run, call.stepId)?.grant).toMatchObject({ access: 'write' });
});

it.each(['vault.locked', 'integrations.account_expired'] as const)(
  'L16 AC 24 / R1840: suspend the selected owner on %s and preserve the failure after returning',
  async (code) => {
    const h = forgeScenario(migratedTestDb());
    const call = h.call('pr_create', creation);
    const { agentId, sessionId, runId } = call;
    const { accountId } = h.target;
    const expected = { agentId, sessionId, runId, accountId, integrationId: 'github' };
    const statuses = h.t.db.conn.prepare('update integration_accounts set status=? where id=?');
    h.options.challenge = () => {
      if (code === 'integrations.account_expired') {
        h.target.expired = true;
        statuses.run('expired', accountId);
      }
      throw new KodaError(code);
    };
    h.wait.request.mockImplementation(async () => {
      h.target.expired = false;
      statuses.run('connected', accountId);
    });
    const result = await h.pipeline.run(call, signal);
    expect(result.errorCode).toBe(code);
    if (code === 'vault.locked') {
      expect(h.wait.hold).toHaveBeenCalledWith(expected, expect.any(AbortSignal));
      expect(h.wait.request).not.toHaveBeenCalled();
    } else {
      expect(h.wait.request).toHaveBeenCalledWith(expected, expect.any(AbortSignal));
      expect(h.wait.hold).not.toHaveBeenCalled();
    }
    expect(h.send).not.toHaveBeenCalled();
    h.options.challenge = undefined;
    expect((await h.pipeline.run(call, signal)).status).toBe('failed');
    expect(h.send).not.toHaveBeenCalled();
    expect((await h.run('pr_create', creation)).status).toBe('done');
    expect(h.writes).toHaveLength(1);
  },
);
it.each(['profile', 'grant', 'step', 'identity', 'connected'] as const)(
  'L16 AC 7 / R1840: skip reconnection when the original %s does not match an expired account',
  async (changed) => {
    const h = forgeScenario(migratedTestDb());
    const call = h.call('pr_list', {});
    const { accountId } = h.target;
    h.options.challenge = () => {
      if (changed !== 'connected')
        h.t.db.conn
          .prepare("update integration_accounts set status='expired' where id=?")
          .run(accountId);
      if (changed === 'profile') h.target.accountId = h.another;
      if (changed === 'grant') h.options.member = false;
      if (changed === 'step')
        h.t.db.conn
          .prepare('update tool_calls set integration_account_id=? where step_id=?')
          .run(h.another, call.stepId);
      if (changed === 'identity')
        h.t.db.conn
          .prepare("update integration_accounts set external_id='3' where id=?")
          .run(accountId);
      throw new KodaError('integrations.account_expired');
    };
    expect((await h.pipeline.run(call, signal)).status).toBe('failed');
    expect(h.wait.request).not.toHaveBeenCalled();
    expect(h.wait.hold).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
  },
);
it('R3038: account expiry after a remote effect cannot start a reconnect or dispatch twice', async () => {
  const h = forgeScenario(migratedTestDb());
  const call = h.call('ci_dispatch', { workflow: 'build.yml', ref: 'topic' });
  const status = h.t.db.conn.prepare('update integration_accounts set status=? where id=?');
  h.options.afterWrite = () => {
    status.run('expired', h.target.accountId);
  };
  expect((await h.pipeline.run(call, signal)).status).toBe('unknown');
  status.run('connected', h.target.accountId);
  h.options.afterWrite = undefined;
  expect((await h.pipeline.runAgain(call, signal)).status).toBe('unknown');
  expect(h.writes).toHaveLength(1);
  expect(h.wait.request).not.toHaveBeenCalled();
  expect(h.wait.hold).not.toHaveBeenCalled();
});

import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn, POLL } from './m4-fixture';
import { expect, it } from 'vitest';
import { gitLabProject } from './m6-gitlab-project-fixture';
import { host } from './m6-native-gitlab-fixture';
import { call, done } from './m4-proposal-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
it.each([
  [401, true],
  [401, false],
  [403, true],
  [403, false],
] as const)(
  'R4020: verify a GitLab %s once and wait only on confirmed expiry (%s)',
  async (denial, expired) => {
    let denied = false;
    const calls: string[] = [];
    const { app, tree, accountId, reconnect, code, repoId } = await gitLabProject(
      desktop,
      'sha1',
      (_req, path) => {
        calls.push(path);
        denied = true;
        return new Response(null, { status: denial });
      },
      () => {
        if (!denied) return;
        calls.push('/user');
        return expired ? new Response(null, { status: 401 }) : undefined;
      },
    );
    const { integrations, conversations, sessions, guardrails } = app.client;
    const { agent } = await app.chat();
    const agentId = agent.id;
    const id = 'gitlab';
    await guardrails.addEgressHost({ host, class: 'write-capable', scope: 'global' });
    await integrations.setScopeEnabled({ id, scopeId: 'read_repository', enabled: true });
    await integrations.setAgentAccess({ id, agentId, access: 'read', askFirst: false });
    await integrations.setAccountAgents({ id, accountId, agentIds: [agentId] });
    const { value: conversation } = await conversations.create({
      kind: 'session',
      agentIds: [agentId],
      worktreeId: tree.id,
    });
    await app.load([turn([call('pr_list', { state: 'open' })]), done]);
    const {
      value: { runId },
    } = await sessions.send({
      conversationId: conversation.id,
      text: 'List open reviews',
      delivery: 'queue',
      uploadIds: [],
    });
    const status = () => app.db.prepare('select status from runs where id=?').pluck().get(runId);
    await expect
      .poll(() => {
        app.clock.advance(0);
        return status();
      }, POLL)
      .toBeOneOf(['completed', 'failed', 'waiting_input', 'waiting_approval']);
    const account = () =>
      app.db.prepare('select status from integration_accounts where id=?').pluck().get(accountId);
    const events = () =>
      app.db
        .prepare(
          "select type from session_events where run_id=? and json_extract(payload,'$.kind')='sign_in' order by seq",
        )
        .pluck()
        .all(runId);
    expect(calls.at(0)).toBe('/merge_requests');
    expect(account()).toBe(expired ? 'expired' : 'connected');
    expect(calls).toEqual(['/merge_requests', '/user']);
    expect(events()).toEqual(expired ? ['input.requested'] : []);
    if (expired) {
      expect(status()).toBe('waiting_input');
      denied = false;
      expect(await reconnect()).toBe(accountId);
      await app.waitForRun(runId);
      expect(events()).toEqual(['input.requested', 'input.answered']);
    }
    expect(status()).toBe('completed');
    expect(account()).toBe('connected');
    expect((await code.forgeStatus({ repoId })).state).toBe('ok');
    expect(calls).toEqual(['/merge_requests', '/user']);
    const codeAfterDenial =
      expired || denial === 401 ? 'integrations.account_expired' : 'integrations.scope_missing';
    expect(
      app.db.prepare('select status,error_code from tool_calls where run_id=?').all(runId),
    ).toEqual([{ status: 'failed', error_code: codeAfterDenial }]);
  },
);

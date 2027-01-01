import { expect, it, onTestFinished, vi } from 'vitest';
import { rejected, statements } from '../../../../test/fixtures/m6-postgres-statements';
import { assertCanaryFreeSync, makeCanary } from '../../../../test/canaries';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { KodaError } from '../../kernel';
import * as net from '../../provider-net';
import { desktopFixture, turn } from './m4-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const id = 'postgres';

function fakePool(sent: string[], marker: string, loseCommit: boolean) {
  const pool = vi.spyOn(net, 'postgresPool').mockReturnValue({
    async run(req) {
      req.guard();
      if (req.fresh) req.sink.add(['user', 'database', 'role'], [['sample', 'team', 't']]);
      else {
        sent.push(req.command.text);
        if (loseCommit && req.command.write)
          throw new KodaError('run.outcome_unknown', { detail: 'commit_outcome_unknown' });
        req.sink.add(['label'], [['record'], [marker]]);
      }
      return req.sink.finish(req.fresh ? 1 : 2, true);
    },
    retire: vi.fn(),
    close: vi.fn(),
  });
  onTestFinished(() => pool.mockRestore());
}

async function setup(canSendMessages = true, peer: 'fake' | 'uncertain' | 'isolated' = 'fake') {
  const sent: string[] = [];
  const marker = makeCanary();
  const isolated = peer === 'isolated';
  if (!isolated) fakePool(sent, marker, peer === 'uncertain');
  const user = isolated ? 'fixture' : 'sample';
  const address = isolated ? 'localhost/postgres' : 'db.test/team';
  const timeoutSeconds = isolated ? 1 : 30;
  const t = await desktop();
  const { integrations: api, secrets } = t.client;
  const row = (await api.list({})).find((e) => e.id === id);
  expect(row?.available).toBe(true);
  const {
    value: { requestId },
  } = await secrets.createForm({
    purposeKey: 'integrations.connect',
    target: { kind: 'integration-connect', id },
    fields: [
      {
        name: 'connectionString',
        label: 'Connection',
        kind: 'secret',
        required: true,
        secretKind: 'api-key',
      },
    ],
  });
  await secrets.submitRequested({
    requestId,
    value: `postgresql://${user}:${encodeURIComponent(marker)}@${address}`,
  });
  const { value } = await api.startConnect({
    id,
    method: 'connection-string',
    mode: { kind: 'new' },
    input: {
      secretFormId: requestId,
      ...(isolated ? { postgres: { tls: 'verify-full', timeoutSeconds } } : {}),
    },
  });
  let connected = false;
  for await (const frame of await api.connectFlow(value)) {
    if (frame.type !== 'items') continue;
    for (const event of frame.items) {
      if (event.state === 'failed') throw new Error(event.error.code);
      if (event.state === 'completed') connected = true;
    }
  }
  expect(connected).toBe(true);
  const account = (await api.list({})).find((e) => e.id === id)?.accounts[0];
  expect(account?.postgres).toEqual({ tls: 'verify-full', timeoutSeconds, roleCanWrite: true });
  const { agent, conversationId } = await t.chat();
  await t.client.guardrails.setAllowUnsandboxed({ value: true, acknowledge: true });
  await t.client.agents.update({
    id: agent.id,
    rev: agent.rev,
    patch: { permissions: { mode: 'full-access', canDeleteFiles: true, canSendMessages } },
  });
  await t.client.conversations.update({ id: conversationId, permissionMode: 'full-access' });
  await api.setAgentAccess({ id, agentId: agent.id, access: 'write', askFirst: false });
  const send = async (name: string, sql: string) => {
    await t.load([turn([{ toolCall: { name, args: { sql } } }]), turn([{ text: 'Finished' }])]);
    const {
      value: { runId },
    } = await t.client.sessions.send({
      conversationId,
      text: 'Check the example data.',
      delivery: 'queue',
      uploadIds: [],
    });
    return runId;
  };
  async function observed() {
    const calls = await t.calls();
    assertCanaryFreeSync({
      markers: [marker],
      payloads: [
        calls,
        t.db.prepare('select payload from events').all(),
        t.db.prepare('select * from integration_activity').all(),
      ],
    });
    return JSON.stringify(calls);
  }
  return { t, sent, api, send, observed };
}

it('L16 AC 39 refuses PostgreSQL copies and fresh remote grants before host discovery', async () => {
  const { api, sent } = await setup();
  const row = (await api.get({ id })).accounts[0];
  if (!row) throw new Error('Expected connected account');
  const key = { id, accountId: row.id };
  const refused = { code: 'integrations.host_grant_unsupported' };
  await expect(api.setAllowOnHosts({ ...key, allow: true })).rejects.toMatchObject(refused);
  await expect(
    api.authorizeHost({ ...key, hostId: 'hst_' + '0'.repeat(26) }),
  ).rejects.toMatchObject(refused);
  await api.setAllowOnHosts({ ...key, allow: false });
  expect((await api.get({ id })).accounts[0]?.allowOnHosts).toBe(false);
  expect(sent).toEqual([]);
});
it('L16 AC 28 reads through the signed account and rejects a modifying CTE before approval or I/O', async () => {
  const { t, sent, send, observed } = await setup();
  await t.waitForRun(await send('postgres__query', 'SELECT label FROM samples'));
  expect(sent).toEqual(['SELECT label FROM samples']);
  expect(await observed()).toContain('record');
  expect(await observed()).not.toContain('postgres__execute');
  const runId = await send(
    'postgres__query',
    'WITH x AS (DELETE FROM samples RETURNING *) SELECT * FROM x',
  );
  await t.waitForRun(runId);
  expect(sent).toHaveLength(1);
  expect(await observed()).toContain('integrations.sql_not_read_only');
  expect((await t.client.approvals.list({ state: 'pending' })).items).toEqual([]);
});

it('L16 AC 28 and L09 AC 7 keep the risky scope send flag ahead of SQL approval', async () => {
  const { t, api, sent, send } = await setup(false);
  await api.setScopeEnabled({ id, scopeId: 'write', enabled: true });
  const runId = await send('postgres__execute', 'DELETE FROM samples WHERE id=5');
  await t.waitForRun(runId);
  expect(
    t.db
      .prepare('select decision, reason_codes from guardrail_decisions where run_id=?')
      .get(runId),
  ).toEqual({ decision: 'deny', reason_codes: JSON.stringify(['flag_send']) });
  expect(sent).toHaveLength(0);
  expect((await t.client.approvals.list({ state: 'pending' })).items).toEqual([]);
});
it('L08 AC 21 and L16 AC 28: losing the commit response prompts once without repeating the statement', async () => {
  const { t, api, sent, send, observed } = await setup(true, 'uncertain');
  await api.setScopeEnabled({ id, scopeId: 'write', enabled: true });
  const sql = 'DELETE FROM records WHERE id=3';
  const runId = await send('postgres__execute', sql);
  await t.waitForRun(runId, 'waiting_approval');
  const approvals = t.client.approvals;
  const initial = (await approvals.list({ state: 'pending' })).items.find((a) => a.runId === runId);
  if (!initial) throw new Error('Missing SQL review');
  await approvals.answer({ approvalId: initial.id, answer: 'allow-once' });
  const pending = async () =>
    (await approvals.list({ state: 'pending', kind: 'outcome_unknown' })).items.filter(
      (a) => a.runId === runId,
    );
  await expect
    .poll(
      async () => {
        t.clock.advance(0);
        return (await pending()).length;
      },
      { timeout: 3000 },
    )
    .toBe(1);
  const [decision] = await pending();
  if (!decision) throw new Error('Expected uncertain outcome');
  expect(decision.options).toEqual(['happened', 'run_again', 'skip']);
  expect(sent).toEqual([sql]);
  await approvals.answer({ approvalId: decision.id, answer: 'skip' });
  expect(await pending()).toEqual([]);
  expect(sent).toEqual([sql]);
  await observed();
});
it('L16 AC 28 rechecks the write scope for a destructive statement after approval', async () => {
  const { t, api, sent, send, observed } = await setup();
  await api.setScopeEnabled({ id, scopeId: 'write', enabled: true });
  const sql = 'DELETE FROM samples WHERE id=5';
  const { approvals } = t.client;
  async function pending() {
    const runId = await send('postgres__execute', sql);
    await t.waitForRun(runId, 'waiting_approval');
    const a = (await approvals.list({ state: 'pending' })).items.find((a) => a.runId === runId);
    if (!a) throw new Error('Expected SQL approval');
    expect(a).toMatchObject({
      alwaysOffered: false,
      reasonCodes: expect.arrayContaining(['sql_write_review']),
    });
    return { runId, approvalId: a.id };
  }
  const first = await pending();
  expect(sent).toHaveLength(0);
  await approvals.answer({ approvalId: first.approvalId, answer: 'allow-once' });
  await t.waitForRun(first.runId);
  expect(sent).toEqual([sql]);
  const second = await pending();
  await api.setScopeEnabled({ id, scopeId: 'write', enabled: false });
  await approvals.answer({ approvalId: second.approvalId, answer: 'allow-once' });
  await t.waitForRun(second.runId);
  expect(sent).toEqual([sql]);
  await observed();
});

it.skipIf(process.env.KODA_ISOLATED_AGENT_POSTGRES !== '1')(
  'L16 AC 28: use a linked agent with the real TLS peer and read-only transactions',
  async () => {
    const { t, send, observed } = await setup(true, 'isolated');
    const outcome = t.db.prepare('select status,error_code from tool_calls where run_id=?');
    const query = async (sql: string, error: string | null) => {
      const runId = await send('postgres__query', sql);
      await t.waitForRun(runId);
      expect(outcome.all(runId)).toEqual([
        { status: error ? 'failed' : 'done', error_code: error },
      ]);
    };
    await query("SELECT 'start' || 'proof' AS proof", null);
    expect((await observed()).includes('startproof')).toBe(true);
    const before = statements().length;
    expect(before).toBeGreaterThan(0);
    for (const [sql, reason] of rejected) await query(sql, 'integrations.' + reason);
    expect(statements()).toHaveLength(before);
    await query('SELECT f()', 'integrations.sql_not_read_only');
    await query('SELECT pg_sleep(60)', 'tool.timeout');
    await query("SELECT CASE WHEN count(*) = 0 THEN 'recov' || 'ered' END AS proof FROM t", null);
    const after = statements().slice(before);
    expect(after.some((line) => line.includes('execute ') && line.includes('pg_sleep'))).toBe(true);
    expect(after.some((line) => line.includes('statement:'))).toBe(false);
    const result = await observed();
    expect(result.includes('recovered')).toBe(true);
    expect(result.includes('postgres__execute')).toBe(false);
    expect((await t.client.approvals.list({ state: 'pending' })).items).toHaveLength(0);
  },
);

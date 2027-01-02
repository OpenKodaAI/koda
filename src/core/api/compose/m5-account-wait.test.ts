import { expect, it, onTestFinished, vi } from 'vitest';
import { createIntegrationPolicy } from '../../integrations';
import { createAccountWait } from './m5-account-wait';
import { isKodaError } from '../../kernel';
import * as covered from './covered';
import * as engines from './engine';
import * as runners from './runner';
import { knowledgeDesktop, local } from './m5-knowledge-fixture';
import { device } from './m5-grants-fixture';

const id = 'github';
async function fixture(locked = false) {
  const anchor = vi.spyOn(covered, 'createCoveredSigning');
  const makeRunner = vi.spyOn(runners, 'buildRunner');
  const makeSearch = vi.spyOn(engines, 'buildSearch');
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  const { t, state, send, tokenForm } = await knowledgeDesktop();
  const { agent, conversationId } = await t.chat('Agent');
  const { accounts, catalogue, secrets, native } = state;
  async function connect(accountId?: string, externalId = 12) {
    send.mockImplementation(async () =>
      Response.json({ id: externalId, login: 'ada', name: 'Ada' }),
    );
    const { requestId } = await tokenForm(id);
    const {
      value: { flowId },
    } = await accounts.startConnect(
      {
        id,
        method: 'token',
        mode: accountId ? { kind: 'reconnect', accountId } : { kind: 'add' },
        input: { secretFormId: requestId },
      },
      local,
    );
    for await (const frame of await accounts.connectFlow({ flowId }, local)) {
      if (frame.type === 'items')
        for (const event of frame.items) if (event.state === 'completed') return event.accountId;
    }
    throw new Error('no adoption');
  }
  const accountId = await connect();
  const signing = anchor.mock.results[0]?.value;
  if (!signing) throw new Error('missing signing');
  const policy = createIntegrationPolicy({
    ...state.k,
    catalogue,
    bus: state.k.domainBus,
    signing,
    view: accounts.view,
    secrets: secrets.store,
    probeApi: vi.fn(),
    untrusted: (text) => text,
  });
  const members = (agentIds: string[]) =>
    policy.setAccountAgents({ id, accountId, agentIds }, local);
  await members([agent.id]);

  const call = makeRunner.mock.calls.at(-1);
  const runner = makeRunner.mock.results.at(-1)?.value;
  const inbox = makeSearch.mock.results.at(-1)?.value?.inbox;
  if (!call || !runner || !inbox) throw new Error('missing engine');
  const [k, { m3, engineRuns }] = call;
  const wait = createAccountWait(k, { m3, engineRuns, runner, inbox, policy });
  onTestFinished(() => wait.close());
  const tool = m3.tools.registry.spec('fixture_read');
  if (!tool) throw new Error('missing fixture');
  const target = { integrationId: id, accountId };
  const rejected: string[] = [];
  async function unrelated(call: Parameters<typeof wait.request>[0], signal: AbortSignal) {
    for (const invalid of [
      { runId: k.ids.next('run') },
      { agentId: k.ids.next('agt') },
      { sessionId: k.ids.next('ses') },
      { integrationId: 'gitlab' },
      { accountId: k.ids.next('acc') },
    ]) {
      try {
        await wait.request({ ...call, ...invalid }, signal);
      } catch (error) {
        if (isKodaError(error)) rejected.push(error.code);
      }
    }
  }
  send.mockClear();
  send.mockImplementation(async () => new Response(null, { status: 401 }));
  const execute = vi.spyOn(tool, 'execute').mockImplementation(async (_args, ctx) => {
    try {
      if (locked) secrets.vault.close();
      await accounts.withActivity({ ...target, tool: 'user' }, async () =>
        native.identity(await accounts.nativeContext(accountId, ctx.signal)),
      );
    } catch (error) {
      if (!isKodaError(error)) throw error;
      const operation = { ...ctx, ...target };
      if (error.code === 'vault.locked') wait.hold(operation, ctx.signal);
      if (error.code === 'integrations.account_expired') {
        await unrelated(operation, ctx.signal);
        await wait.request(operation, ctx.signal);
      }
      throw error;
    }
    throw new Error('expected 401');
  });
  await t.load([
    { stream: [{ toolCall: { name: 'fixture_read', args: {} } }] },
    { stream: [{ text: 'done' }] },
  ]);
  const {
    value: { runId },
  } = await t.client.sessions.send({
    conversationId,
    text: 'hello',
    uploadIds: [],
    delivery: 'queue',
  });
  t.clock.advance(0);
  await t.waitForRun(runId, locked ? 'held' : 'waiting_input');
  const events = () =>
    t.db
      .prepare(
        "select type,principal from session_events where run_id=? and json_extract(payload,'$.kind')='sign_in' order by seq",
      )
      .all(runId);
  const items = () => inbox.list({ filter: 'all', showRead: false }).items;
  return {
    t,
    k,
    connect,
    accountId,
    accounts,
    runId,
    events,
    items,
    execute,
    members,
    wait,
    rejected,
    send,
    changeAccess: () =>
      policy.setAgentAccess({ id, agentId: agent.id, access: 'write', askFirst: true }, local),
  };
}

it('L16 AC 24: native 401 waits for local adoption of the same identity without repeating the call', async () => {
  const f = await fixture();
  expect(f.accounts.account(id, f.accountId).status).toBe('expired');
  // The rejected operation and the subsequent health probe both reached the HTTP boundary.
  expect(f.send).toHaveBeenCalledTimes(2);
  expect(f.rejected).toEqual(Array(5).fill('integrations.account_expired'));
  f.k.domainBus.emit('integration.account_reconnected', {
    integrationId: id,
    accountId: f.accountId,
    actor: device,
  });
  expect(f.events()).toEqual([{ type: 'input.requested', principal: 'system' }]);
  expect(f.items()).toMatchObject([
    {
      title: { key: 'integrations.account_expired' },
      href: '/integrations?integration=github&account=' + f.accountId,
    },
  ]);
  await expect(async () =>
    f.accounts.startConnect(
      { id, method: 'token', mode: { kind: 'reconnect', accountId: f.accountId } },
      { principal: device, clientId: 'device' },
    ),
  ).rejects.toMatchObject({ code: 'rpc.forbidden' });
  const other = await f.connect(undefined, 42);
  await f.connect(other, 42);
  expect(f.events()).toHaveLength(1);
  await f.connect(f.accountId);
  await f.t.waitForRun(f.runId);
  expect(f.events().at(-1)).toMatchObject({ type: 'input.answered', principal: 'local-desktop' });
  expect(
    f.t.db.prepare('select status,error_code from tool_calls where run_id=?').get(f.runId),
  ).toMatchObject({ status: 'failed', error_code: 'integrations.account_expired' });
  // The run itself leaves its own item: nobody was looking (L25 §5.2).
  expect(
    f.items().filter((item: { title: { key: string } }) => item.title.key !== 'inbox.run_finished'),
  ).toEqual([]);
  expect(f.execute).toHaveBeenCalledOnce();
});

it.each([1, 61000])(
  'L16 §5.6: locked vault holds a local-model run until unlock at %d ms',
  async (delay) => {
    const f = await fixture(true);
    f.t.clock.advance(delay);
    expect(f.t.db.prepare('select status,hold_reason from runs where id=?').get(f.runId)).toEqual({
      status: 'held',
      hold_reason: 'credentials',
    });
    expect(f.events()).toHaveLength(0);
    await f.t.unlock();
    await f.t.waitForRun(f.runId);
    expect(f.execute).toHaveBeenCalledOnce();
  },
);

it.each([
  'pause',
  'stop',
  'deadline',
  'grant',
  'identity',
  'removed',
  'probe',
  'close',
  'changed grant',
])('L16 AC 24: %s cannot answer a pending sign-in', async (reason) => {
  const f = await fixture();
  const { runId, t, accountId } = f;
  if (reason === 'pause') await t.client.runs.pause({ runId });
  if (reason === 'close') f.wait.close();
  if (reason === 'stop') await t.client.runs.stop({ runId });
  if (reason === 'deadline') {
    // The 30 seconds of the tool are not the time of the person (R5859). The sign-in has its own.
    t.clock.advance(9 * 60_000);
    await new Promise(setImmediate);
    expect(f.events().at(-1)).toMatchObject({ type: 'input.requested' });
    t.clock.advance(60_000);
  }
  if (reason === 'grant') await f.members([]);
  if (reason === 'changed grant') await f.changeAccess();
  if (reason === 'removed') await f.accounts.disconnectAccount({ id, accountId }, local);
  if (reason === 'identity') {
    t.db.prepare("update integration_accounts set external_id='42' where id=?").run(accountId);
    await f.connect(accountId, 42);
  }
  if (reason === 'probe') {
    f.k.db.write((tx) => {
      tx.conn
        .prepare("update integration_accounts set status='connected' where id=?")
        .run(accountId);
      f.k.feed.append(tx, [{ topic: 'integrations', entityId: id, op: 'upsert' }]);
    });
  }
  await expect
    .poll(() => f.events().at(-1))
    .toMatchObject({ type: 'input.expired', principal: 'system' });
  // The run itself leaves its own item: nobody was looking (L25 §5.2).
  expect(
    f.items().filter((item: { title: { key: string } }) => item.title.key !== 'inbox.run_finished'),
  ).toEqual([]);
  expect(f.execute).toHaveBeenCalledOnce();
  if (reason === 'pause') {
    await f.connect(accountId);
    await t.waitForRun(runId, 'paused');
    await t.client.runs.stop({ runId });
  }
});

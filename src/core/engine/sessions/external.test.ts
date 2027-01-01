import { createSessionsService } from '../runs/service';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fullDisk, migratedTestDb } from '../../db/testing';
import { createGroupContext } from './group-context';
import { engineHarness, type EngineHarness } from '../runs/testing';

const mismatch = expect.objectContaining({ code: 'run.external_session_required' });
let h: EngineHarness;
beforeEach(() => {
  h = engineHarness(migratedTestDb());
});
afterEach(() => h.close());

function connect(agentId: string) {
  const accountId = h.ids.next('acc');
  h.db.write(({ conn }) => {
    conn
      .prepare(
        "insert into integration_accounts (id,integration_id,external_id,name,handle,auth_method,connected_at) values (?,'telegram',?,'Bot','bot','token',0)",
      )
      .run(accountId, accountId);
    conn.prepare('insert into integration_account_agents values (?,?)').run(accountId, agentId);
  });
  return accountId;
}

const bufferSize = () => h.db.conn.prepare('select count(*) from bridge_chat_buffer').pluck().get();

function setup() {
  const { agentId, conversationId } = h.addAgent('Ada', { permissionMode: 'full-access' });
  const accountId = connect(agentId);
  const raise = vi.fn();
  h.ctx.taint.raise = raise;
  const input = {
    kind: 'bridge' as const,
    accountId,
    chatId: 'group',
    group: true,
    senderId: 'one',
    senderName: 'Bob',
    deliveryId: 'd1',
    text: '@Other hello',
  };
  const authority = { resolve: () => ({ agentId, owner: false, allowed: true }) };
  return { agentId, conversationId, input, authority, raise, external: h.core.external };
}
it('L06 AC 54: enforces the resolved thread even for replays, retries and desktop sends', () => {
  const { external, input, authority, conversationId, raise } = setup();
  expect(() => external.deliver({ ...input, conversationId }, authority)).toThrowError(mismatch);
  const first = external.deliver(input, authority);
  if (first.status !== 'queued') throw new Error('no run');
  expect(external.deliver(input, authority)).toEqual({ ...first, status: 'duplicate' });
  expect(external.deliver({ ...input, deliveryId: 'd2' }, authority)).toMatchObject({
    conversationId: first.conversationId,
    status: 'queued',
  });
  expect(
    external.deliver({ ...input, chatId: 'private', group: false }, authority),
  ).not.toMatchObject({ conversationId: first.conversationId });
  expect(() =>
    external.deliver(
      { ...input, chatId: 'other', conversationId: first.conversationId },
      authority,
    ),
  ).toThrowError(mismatch);
  expect(() => h.send(first.conversationId, 'owner notes')).toThrowError(mismatch);
  expect(raise).toHaveBeenCalledTimes(3);
  expect(h.db.conn.prepare('select count(*) from runs').pluck().get()).toBe(3);
});
it('L06 AC 59: separates two senders, a webhook and the desktop, with no mentions or directives', () => {
  const { external, input, authority, conversationId, agentId } = setup();
  h.addAgent('Other');
  const owner = { resolve: () => ({ ...authority.resolve(), owner: true }) };
  const hook = h.automation();
  const { automationId } = hook;
  external.deliver({ ...input, group: false, text: '/remember private' }, owner);
  external.deliver({ ...input, senderId: 'two', deliveryId: 'd2' }, authority);
  external.deliver({ ...hook, text: 'payload', deliveryId: 'd1' }, authority);
  expect(h.conversations.openDm(agentId).conversation.id).toBe(conversationId);
  const rows = h.db.conn
    .prepare(
      'select c.external_thread_key as key,r.agent_id as agent,r.instruction_source as source,r.permission_mode as mode,r.unattended from runs r join conversations c on c.id=r.conversation_id order by r.rowid',
    )
    .all();
  expect(rows).toEqual([
    {
      key: input.accountId + ':group:one',
      agent: agentId,
      source: 'owner',
      mode: 'full-access',
      unattended: 1,
    },
    {
      key: input.accountId + ':group:two',
      agent: agentId,
      source: 'external',
      mode: 'ask',
      unattended: 1,
    },
    { key: 'aut:' + automationId, agent: agentId, source: 'external', mode: 'ask', unattended: 1 },
  ]);
  expect(() =>
    h.db.write(({ conn }) =>
      conn
        .prepare('update conversations set external_thread_key=? where id=?')
        .run('aut:' + automationId, conversationId),
    ),
  ).toThrow(/unique/i);
  expect(() => external.deliver(input, authority)).toThrowError(mismatch);
});
it('L06 AC 54: checks registry and account again and fails closed on unknown fields', () => {
  const { external, input, authority } = setup();
  external.deliver(input, authority);
  expect(external.deliver(input, { resolve: () => null })).toEqual({
    status: 'dropped',
    reason: 'unpaired',
  });
  expect(
    external.deliver(input, { resolve: () => ({ ...authority.resolve(), allowed: false }) }),
  ).toEqual({ status: 'dropped', reason: 'audience' });
  for (const patch of [
    { senderId: 'a:b' },
    { owner: true },
    { uploadIds: ['foreign'] },
    { senderId: '' },
  ]) {
    expect(() => external.deliver({ ...input, ...patch }, authority)).toThrowError(
      expect.objectContaining({ code: 'rpc.invalid_input' }),
    );
  }
  h.db.write(({ conn }) =>
    conn.prepare('delete from integration_account_agents where account_id=?').run(input.accountId),
  );
  expect(() => external.deliver(input, authority)).toThrowError(mismatch);
  expect(h.db.conn.prepare('select count(*) from messages').pluck().get()).toBe(1);
});

it('L16 AC 35: keeps the last 20 visible group updates since this sender, drops bystanders and purges on disconnect', () => {
  const { external, input, authority } = setup();
  const unpaired = { resolve: () => null };
  const post = (n: number, text = 'context-' + n) =>
    external.deliver({ ...input, deliveryId: 'b' + n, senderId: 'bystander', text }, unpaired);
  for (let i = 0; i < 25; i++) expect(post(i)).toEqual({ status: 'dropped', reason: 'unpaired' });
  expect(h.db.conn.prepare('select count(*) from runs').pluck().get()).toBe(0);
  const first = external.deliver(input, authority);
  if (first.status !== 'queued') throw new Error('no run');
  const payload = external.triggerPayload(first.runId);
  expect(payload?.split('\n')).toHaveLength(20);
  expect(payload).toContain('context-5');
  expect(payload).not.toContain('context-4');
  post(26);
  const next = external.deliver({ ...input, deliveryId: 'd2' }, authority);
  if (next.status !== 'queued') throw new Error('no run');
  expect(external.triggerPayload(next.runId)).toBe('Bob: context-26');
  expect(external.triggerPayload(first.runId)).toBe(payload);
  expect(h.db.conn.prepare('select count(*) from messages').pluck().get()).toBe(2);
  h.db.write((tx) => external.disconnect(input.accountId, tx));
  expect(external.triggerPayload(first.runId)).toBeNull();
  expect(bufferSize()).toBe(0);
});
it('L16 AC 35: bounds chat characters, rejects replays and expires the window', () => {
  const { external, input, authority } = setup();
  const unpaired = { resolve: () => null };
  const post = (text: string) =>
    external.deliver({ ...input, senderId: 'bystander', deliveryId: 'b', text }, unpaired);
  post('A'.repeat(9000));
  post('overwrite');
  const first = external.deliver(input, authority);
  if (first.status !== 'queued') throw new Error('no run');
  expect(external.triggerPayload(first.runId)).toHaveLength(8000);
  expect(external.triggerPayload(first.runId)).not.toContain('overwrite');
  h.clock.advance(86_400_001);
  expect(bufferSize()).toBe(0);
  expect(external.triggerPayload(first.runId)).toBeNull();
  const later = external.deliver({ ...input, deliveryId: 'later', senderId: 'other' }, authority);
  if (later.status !== 'queued') throw new Error('no run');
  expect(external.triggerPayload(later.runId)).toBeNull();
  expect(bufferSize()).toBe(1);
});

it('L06 AC 54: a desktop send cannot steer a bridge queue even when its conversation id is known', () => {
  const { conversationId } = h.addAgent('Ada');
  const first = h.send(conversationId, 'first');
  h.db.write(({ conn }) =>
    conn
      .prepare(
        "update conversations set external_thread_key='acc_a:group:user',origin='bridge',hidden=1 where id=?",
      )
      .run(conversationId),
  );
  expect(() =>
    h.send(conversationId, 'private', 'local-desktop', { delivery: 'steer' }),
  ).toThrowError(mismatch);
  expect(
    h.db.conn.prepare('select count(*) from messages where id<>?').pluck().get(first.messageId),
  ).toBe(0);
});

it('L06 AC 54: rolls back a blocked delivery and refuses retry from a desktop principal', async () => {
  const { external, input, authority, agentId } = setup();
  delete h.ctx.taint.raise;
  expect(() => external.deliver(input, authority)).toThrowError(
    expect.objectContaining({ code: 'guardrail.denied' }),
  );
  expect(
    h.db.conn.prepare("select count(*) from conversations where origin='bridge'").pluck().get(),
  ).toBe(0);
  expect(h.db.conn.prepare('select count(*) from engine_external_deliveries').pluck().get()).toBe(
    0,
  );
  h.ctx.taint.raise = vi.fn();
  const result = external.deliver(input, authority);
  if (result.status !== 'queued') throw new Error('delivery');
  h.core.scheduler.pass();
  const messageId = h.core.writer.startAgentMessage(result.runId, agentId);
  h.core.writer.delta(messageId, 'text', 'reply');
  h.core.writer.complete(messageId, 'complete');
  h.core.transitions.apply(result.runId, 'final', 'system');
  const service = createSessionsService(h.core, (id) => h.conversations.get(id));
  await expect(service.retry({ messageId }, 'local-desktop')).rejects.toMatchObject({
    code: 'run.external_session_required',
  });
});

it('L06 AC 59: account identity and webhook thread both delimit history', () => {
  const { external, input, authority, agentId } = setup();
  const other = connect(agentId);
  const automation = {
    ...h.automation(),
    deliveryId: 'd1',
    text: 'payload',
  };
  for (const update of [
    input,
    { ...input, accountId: other },
    automation,
    { ...automation, threadId: 'test' },
    { ...automation, threadId: `${other}:C1:17.5` },
    { ...automation, ...h.automation() },
  ])
    expect(external.deliver(update, authority).status).toBe('queued');
  expect(h.db.conn.prepare('select count(distinct conversation_id) from runs').pluck().get()).toBe(
    6,
  );
  expect(
    h.db.conn
      .prepare("select count(*) from runs where initiating_principal like 'webhook:%'")
      .pluck()
      .get(),
  ).toBe(4);
});

it('R4125: an engaged kill switch and an archived agent drop the message, and a paused agent holds it', () => {
  const { external, input, authority, agentId } = setup();
  const agent = h.agents.get(agentId);
  if (!agent) throw new Error('agent');
  h.engage(true);
  expect(external.deliver(input, authority)).toEqual({ status: 'dropped', reason: 'kill-switch' });
  expect(external.deliver(input, { resolve: () => null })).toEqual({
    status: 'dropped',
    reason: 'unpaired',
  });
  expect(bufferSize()).toBe(0);
  h.engage(false);
  h.agents.set(agentId, { ...agent, state: 'archived' });
  expect(external.deliver(input, authority)).toEqual({
    status: 'dropped',
    reason: 'agent-archived',
  });
  expect(h.db.conn.prepare('select count(*) from messages').pluck().get()).toBe(0);
  h.agents.set(agentId, { ...agent, state: 'paused' });
  const kept = external.deliver(input, authority);
  if (kept.status !== 'queued') throw new Error('no run');
  h.core.scheduler.pass();
  expect(h.run(kept.runId)).toMatchObject({ status: 'held', hold_reason: 'agent-paused' });
});

it('R4126: takes the run identity the automation module built and joins its transaction', () => {
  const { external, authority } = setup();
  const routine = { ...h.automation('rtn'), chainDepth: 2 };
  const input = { ...routine, deliveryId: 'd1', text: 'payload' };
  expect(() =>
    h.db.write((tx) => {
      external.deliver(input, authority, tx);
      throw new Error('the caller failed');
    }),
  ).toThrow('the caller failed');
  expect(h.db.conn.prepare('select count(*) from conversations where hidden=1').pluck().get()).toBe(
    0,
  );
  const run = external.deliver(input, authority);
  if (run.status !== 'queued') throw new Error('no run');
  expect(h.run(run.runId)).toMatchObject({
    trigger: 'routine',
    initiating_principal: routine.principal,
    automation_run_id: routine.automationRunId,
    chain_depth: 2,
    unattended: 1,
    instruction_source: 'external',
  });
  expect(
    h.db.conn
      .prepare('select origin, automation_id from conversations where id=?')
      .get(run.conversationId),
  ).toEqual({ origin: 'routine', automation_id: routine.automationId });
  for (const patch of [
    { principal: 'pairing' as const },
    { principal: 'webhook:x' as const },
    { automationId: h.ids.next('agt') as unknown as typeof routine.automationId },
    { threadId: 'two words' },
    { chainDepth: -1 },
  ])
    expect(() => external.deliver({ ...input, ...patch }, authority)).toThrowError(
      expect.objectContaining({ code: 'rpc.invalid_input' }),
    );
});

it('L18 AC 76: opening a delivery decides everything first and writes only the empty thread', () => {
  const { external, input, authority, agentId } = setup();
  const agent = h.agents.get(agentId);
  if (!agent) throw new Error('agent');
  const count = (table: string) => h.db.conn.prepare(`select count(*) from ${table}`).pluck().get();
  h.agents.set(agentId, { ...agent, state: 'archived' });
  expect(external.open(input, authority)).toEqual({ status: 'dropped', reason: 'agent-archived' });
  expect(h.db.conn.prepare("select 1 from conversations where origin='bridge'").get()).toBe(
    undefined,
  );
  h.agents.set(agentId, agent);
  const file = { ...input, text: '', files: 1 };
  const opened = external.open(file, authority);
  if (opened.status !== 'open') throw new Error('not open');
  expect(opened.agentId).toBe(agentId);
  expect([count('messages'), count('runs')]).toEqual([0, 0]);
  const sent = external.deliver(file, authority);
  expect(sent).toMatchObject({ status: 'queued', conversationId: opened.conversationId });
  expect(external.open(file, authority)).toEqual({ ...sent, status: 'duplicate' });
  expect(h.db.conn.prepare('select blocks from messages').pluck().get()).toBe('[]');
  for (const empty of [
    { ...file, files: 0 },
    { ...input, text: ' ' },
  ])
    expect(() => external.deliver(empty, authority)).toThrowError(
      expect.objectContaining({ code: 'rpc.invalid_input' }),
    );
});

it('L18 AC 59: the history of the vendor replaces the buffer, and the context outlives a restart', () => {
  const { external, input, authority } = setup();
  const line = (messageId: string, senderId: string, text: string) => ({
    messageId,
    senderId,
    senderName: senderId,
    text,
  });
  external.deliver(
    { ...input, deliveryId: 'stale', senderId: 'x', text: 'stale' },
    { resolve: () => null },
  );
  const run = external.deliver(
    {
      ...input,
      context: [
        line('h1', 'x', 'before the last question'),
        line('h2', 'one', 'my last question'),
        line('h3', 'x', 'after it'),
        line('d1', 'one', 'the question itself'),
      ],
    },
    authority,
  );
  if (run.status !== 'queued') throw new Error('no run');
  expect(external.triggerPayload(run.runId)).toBe('x: after it');
  external.stop();
  expect(external.triggerPayload(run.runId)).toBe('x: after it');
  const next = external.deliver(
    { ...input, deliveryId: 'd2', context: [line('h4', 'one', 'q'), line('h5', 'y', 'late')] },
    authority,
  );
  if (next.status !== 'queued') throw new Error('no run');
  external.stop();
  // Its own message is no longer kept, so nothing is guessed about what came before it.
  expect(external.triggerPayload(run.runId)).toBeNull();
  expect(external.triggerPayload(next.runId)).toBe('y: late');
});

it('L18 AC 60: closing a sender keeps the conversation archived, and nobody continues it', () => {
  const { external, input, authority } = setup();
  const send = (patch: Partial<typeof input>) => {
    const result = external.deliver({ ...input, ...patch }, authority);
    if (result.status !== 'queued') throw new Error('no run');
    return result.conversationId;
  };
  const one = send({});
  const two = send({ senderId: 'two', deliveryId: 'd2' });
  const other = send({ accountId: connect(authority.resolve().agentId), deliveryId: 'd3' });
  const close = (match: { accountId: string; senderId?: string }) =>
    h.db.write((tx) => external.close(tx, match));
  expect(close({ accountId: input.accountId, senderId: 'one' })).toEqual([one]);
  expect(h.db.conn.prepare('select status from conversations where id=?').pluck().get(one)).toBe(
    'archived',
  );
  expect(() => h.send(one, 'desktop')).toThrowError(mismatch);
  expect(send({ deliveryId: 'd4' })).not.toBe(one);
  expect(send({ senderId: 'two', deliveryId: 'd5' })).toBe(two);
  expect(close({ accountId: input.accountId })).toHaveLength(2);
  expect(close({ accountId: input.accountId })).toEqual([]);
  expect(h.db.conn.prepare('select status from conversations where id=?').pluck().get(other)).toBe(
    'active',
  );
});

it('R5769: what others wrote in a group is removed a minute after a removal that failed', () => {
  const { agentId } = h.addAgent('Ada');
  h.db.conn
    .prepare("insert into bridge_chat_buffer values (?, 'chat', 'event', 'user', 'Ada', 'Hi', ?)")
    .run(connect(agentId), h.clock.now());
  const group = createGroupContext(h);
  group.start();
  const room = fullDisk(h.db);
  h.clock.advance(24 * 3_600_000);
  room();
  expect(bufferSize()).toBe(1);
  h.clock.advance(60_000);
  expect(bufferSize()).toBe(0);
  group.stop();
});

import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn } from './m4-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it('L12 §5.3: a slash skill is a single recorded load before the first request with untouched arguments', async () => {
  const t = await desktop();
  const { agent, conversationId } = await t.chat();
  const instructions = 'Number every line and cite the source.';
  await t.client.skills.create({
    form: {
      name: 'chapter',
      scope: 'agent',
      agentId: agent.id,
      title: 'Chapter',
      description: 'Format a chapter.',
      instructions,
      files: [],
      tools: [],
    },
  });
  await t.load(
    ['One', 'Two'].map((text) => ({ stream: [{ text }], usage: { input: 4096, output: 14 } })),
  );
  for (const text of ['/chapter first paragraph', 'continue']) {
    const { value } = await t.client.sessions.send({
      conversationId,
      text,
      uploadIds: [],
      delivery: 'queue',
    });
    await t.waitForRun(value.runId);
  }
  expect(t.db.prepare('select tool_name,status from tool_calls').all()).toEqual([
    { tool_name: 'load_skill', status: 'done' },
  ]);
  const usage = await t.client.context.usage({ conversationId });
  expect(usage.categories.find((c) => c.id === 'skills')?.tokens).toBeGreaterThan(0);
  const calls = await t.calls();
  expect(calls).toHaveLength(2);
  for (const call of calls) {
    const prompt = JSON.stringify(call['prompt']);
    expect(prompt).toContain('first paragraph');
    expect(prompt).toContain(instructions);
  }
});

it.each([
  { mode: 'ask', permissionMode: 'ask', approval: true },
  // What the person chose in the chat holds there (ADR 0208).
  { mode: 'ask', permissionMode: 'auto-edit', approval: false },
  { mode: 'auto-edit', permissionMode: 'ask', approval: true },
  { mode: 'auto-edit', permissionMode: 'auto-edit', approval: false },
] as const)(
  'L11 §5.2: slash remember observes agent $mode and conversation $permissionMode before saving a fact',
  async ({ mode, permissionMode, approval }) => {
    const t = await desktop();
    const { agent, conversationId } = await t.chat();
    if (mode === 'auto-edit')
      await t.client.agents.update({
        id: agent.id,
        rev: agent.rev,
        patch: { permissions: { mode } },
      });
    await t.client.conversations.update({ id: conversationId, permissionMode });
    const content = 'Use the east gate by the river.';
    await t.load([turn([{ text: 'Saved' }])]);
    const { value } = await t.client.sessions.send({
      conversationId,
      text: '/remember ' + content,
      uploadIds: [],
      delivery: 'queue',
    });
    await t.waitForRun(value.runId);
    expect(t.db.prepare('select tool_name,status from tool_calls').all()).toEqual([
      { tool_name: 'remember', status: 'done' },
    ]);
    const approvalId = t.db
      .prepare("select id from approvals where kind='memory.write' and run_id=?")
      .pluck()
      .get(value.runId) as `apr_${string}` | undefined;
    if (approval) {
      expect(approvalId).toBeDefined();
      expect(
        (await t.client.memory.list({ scope: 'agent', agentId: agent.id })).items,
      ).toHaveLength(0);
      await t.client.approvals.answer({ approvalId: approvalId!, answer: 'allow-once' });
    } else expect(approvalId).toBeUndefined();
    const result = await t.client.memory.list({ scope: 'agent', agentId: agent.id });
    expect(result.items).toMatchObject([{ content, pinned: false, kind: 'fact' }]);
  },
);

it('L11 AC 2, L09 AC 21: a tainted slash remember only proposes a nonblocking write', async () => {
  const t = await desktop();
  const { agent, conversationId } = await t.chat();
  await t.client.agents.update({
    id: agent.id,
    rev: agent.rev,
    patch: { permissions: { mode: 'auto-edit' } },
  });
  await t.client.conversations.update({ id: conversationId, permissionMode: 'auto-edit' });
  await t.load(['Ready', 'Review'].map((text) => turn([{ text }])));
  const send = async (text: string) =>
    (await t.client.sessions.send({ conversationId, text, uploadIds: [], delivery: 'queue' })).value
      .runId;
  const first = await send('Hello');
  await t.waitForRun(first);
  t.db
    .prepare(
      `insert into session_taint(session_id,state,exposed_at,tainted_at,sources)
select session_id,'tainted',0,0,'[]' from runs where id=? on conflict(session_id) do update set state='tainted',tainted_at=0`,
    )
    .run(first);
  const runId = await send('/remember Review the floorboards.');
  await t.waitForRun(runId);
  const row = () =>
    t.db
      .prepare('select status,source,pinned,run_id,agent_id from memories where run_id=?')
      .get(runId);
  expect(row()).toEqual({
    status: 'pending',
    source: 'agent',
    pinned: 0,
    run_id: runId,
    agent_id: agent.id,
  });
  const approval = t.db
    .prepare("select id,blocking from approvals where kind='memory.write' and run_id=?")
    .get(runId) as { id: `apr_${string}`; blocking: number };
  expect(approval.blocking).toBe(0);
  await t.client.approvals.answer({ approvalId: approval.id, answer: 'deny' });
  expect(row()).toMatchObject({ status: 'rejected' });
});

it('L11 §5.2: a slash remember with missing or oversized content refuses before enqueue', async () => {
  const t = await desktop();
  const { conversationId } = await t.chat();
  for (const content of ['  ', 'a'.repeat(4001)]) {
    await expect(
      t.client.sessions.send({
        conversationId,
        text: '/remember ' + content,
        uploadIds: [],
        delivery: 'queue',
      }),
    ).rejects.toMatchObject({ code: 'memory.invalid' });
  }
  expect(t.db.prepare('select count(*) from runs').pluck().get()).toBe(0);
});

it('L09 §5.3: a plan session refuses slash remember before writing or requesting a model', async () => {
  const t = await desktop();
  const { conversationId } = await t.chat();
  await t.client.conversations.update({ id: conversationId, permissionMode: 'plan' });
  await t.load([turn([{ text: 'Unexpected' }])]);
  const {
    value: { runId },
  } = await t.client.sessions.send({
    conversationId,
    text: '/remember draft only',
    uploadIds: [],
    delivery: 'queue',
  });
  await t.waitForRun(runId, 'failed');
  expect(t.db.prepare('select count(*) from memories').pluck().get()).toBe(0);
  expect(await t.calls()).toHaveLength(0);
});

it('L09 §5.7: changing the skill during tool approval cannot substitute different instructions', async () => {
  const t = await desktop();
  const { agent, conversationId } = await t.chat();
  const form = {
    name: 'my-guide',
    scope: 'agent' as const,
    agentId: agent.id,
    title: 'Guide',
    description: 'Guide the reader.',
    instructions: 'First revision.',
    files: [],
    tools: [],
  };
  const skill = (await t.client.skills.create({ form })).value;
  await t.client.guardrails.createRule({
    rule: { agentId: agent.id, toolName: 'load_skill', matcher: { kind: 'tool' }, effect: 'ask' },
  });
  await t.load([turn([{ text: 'Unexpected' }])]);
  const {
    value: { runId },
  } = await t.client.sessions.send({
    conversationId,
    text: '/my-guide chapter',
    uploadIds: [],
    delivery: 'queue',
  });
  await t.waitForRun(runId, 'waiting_approval');
  const approvalId = t.db
    .prepare("select id from approvals where run_id=? and state='pending'")
    .pluck()
    .get(runId) as `apr_${string}`;
  await t.client.skills.update({
    id: skill.id,
    baseVersion: skill.version,
    form: { ...form, instructions: 'Replacement revision.' },
  });
  await t.client.approvals.answer({ approvalId, answer: 'allow-once' });
  await t.waitForRun(runId, 'failed');
  expect(
    t.db.prepare('select status,error_code from tool_calls where run_id=?').get(runId),
  ).toEqual({ status: 'failed', error_code: 'skill.not_available' });
  expect(await t.calls()).toHaveLength(0);
});

it('L07 §5.10: a disabled slash skill cannot join the head or be loaded on dequeue', async () => {
  const t = await desktop();
  const { agent, conversationId } = await t.chat();
  const { value: skill } = await t.client.skills.create({
    form: {
      name: 'guide',
      scope: 'global',
      title: 'Guide',
      description: 'Guide the reader.',
      instructions: 'Nothing should see this.',
      files: [],
      tools: [],
    },
  });
  await t.load([turn([{ text: 'First', delayMs: 500 }]), turn([{ text: 'Unexpected' }])]);
  const send = async (text: string, delivery: 'queue' | 'steer') =>
    (await t.client.sessions.send({ conversationId, text, uploadIds: [], delivery })).value;
  const first = await send('Say hello', 'queue');
  const next = await send('/guide secret chapter', 'steer');
  expect(next.disposition).toBe('queued_no_steer');
  await t.client.skills.setEnabled({ agentId: agent.id, skillId: skill.id, enabled: false });
  expect((await t.client.runs.promote({ runId: next.runId })).value.id).toBe(next.runId);
  await expect
    .poll(async () => {
      t.clock.advance(0);
      return (await t.calls()).length;
    })
    .toBe(1);
  t.clock.advance(600);
  await t.waitForRun(first.runId);
  await t.waitForRun(next.runId, 'failed');
  expect(t.db.prepare('select error_code from runs where id=?').pluck().get(next.runId)).toBe(
    'skill.not_available',
  );
  const calls = await t.calls();
  expect(calls).toHaveLength(1);
  expect(JSON.stringify(calls[0]?.['prompt'])).not.toContain('secret chapter');
});

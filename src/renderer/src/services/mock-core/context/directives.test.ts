import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { seededConnectionId } from '../providers-seed';
import { MockScripts } from '../simulator/scripted-model';
import { createMockCore, fixtureId, type MockCore } from '..';

let core: MockCore;
const conversationId = fixtureId('cnv', 'dm-nova');
import { passLead } from './test-lead';
const agentId = fixtureId('agt', 'nova');
const content = 'Only use    metric\nmeasurements in examples.';
beforeEach(() => {
  vi.useFakeTimers();
  core = createMockCore({ params: new URLSearchParams('live=off') });
  const model = core.state.providers.models[0]!;
  core.state.conversation(conversationId).modelId = model.id;
  model.profile.runtime = 'native';
  const agent = core.state.agent(agentId);
  agent.memoryEnabled = true;
  agent.permissions.mode = 'ask';
});
afterEach(() => {
  core.dispose();
  vi.useRealTimers();
});
const send = (text: string) =>
  core.client.sessions.send({ conversationId, text, delivery: 'queue', uploadIds: [] });
const entries = async (status: 'pending' | 'active' = 'active') =>
  (await core.client.memory.list({ agentId, scope: 'agent', status })).items.filter(
    (row) => row.content === content,
  );
const cards = async () =>
  (await core.client.messages.list({ conversationId })).items
    .flatMap((m) => m.blocks)
    .filter((b) => b.type === 'memory' && b.text.startsWith('Only use'));
async function play(text = '/remember  ' + content + ' ') {
  const {
    value: { runId },
  } = await send(text);
  await vi.advanceTimersByTimeAsync(20_000);
  return core.client.runs.get({ id: runId });
}
async function pending() {
  const run = await play();
  expect(run.state).toBe('completed');
  expect(run.steps).toMatchObject([{ kind: 'tool', toolName: 'remember', status: 'done' }]);
  const queued = core.sim.sessions
    .log(conversationId)
    .events.find((e) => e.runId === run.id && e.type === 'run.queued');
  expect(queued?.payload.directive).toEqual({ kind: 'remember' });
  expect(JSON.stringify(queued)).not.toContain('Only use');
  expect(await entries()).toHaveLength(0);
  const [row] = await entries('pending');
  const [approval] = (await core.client.approvals.list({ state: 'pending', kind: 'memory.write' }))
    .items;
  expect(approval).toMatchObject({
    blocking: false,
    runId: run.id,
    options: ['allow-once', 'deny'],
    stepId: null,
  });
  expect(row).toMatchObject({
    source: 'agent',
    scope: 'agent',
    kind: 'fact',
    pinned: false,
    provenance: { runId: run.id, approvalId: approval!.id },
  });
  expect(await cards()).toMatchObject([
    { status: 'pending', memoryId: row!.id, approvalId: approval!.id },
  ]);
  return { approvalId: approval!.id, id: row!.id };
}

it('L11: defers an ask-mode agent write despite a broader conversation, then publishes the approved card once', async () => {
  core.state.conversation(conversationId).permissionMode = 'auto-edit';
  const { approvalId, id } = await pending();
  const accept = () => core.client.approvals.answer({ approvalId, answer: 'allow-once' });
  await accept();
  await accept();
  expect(await entries()).toMatchObject([
    { id, title: 'Only use metric measurements in examples.', status: 'active', content },
  ]);
  expect(await entries('pending')).toHaveLength(0);
  expect(await cards()).toMatchObject([{ status: 'saved', memoryId: id }]);
});

it.each(['deny', 'expire'] as const)(
  'L11: %s discards the proposal without holding the run',
  async (choice) => {
    const { approvalId } = await pending();
    if (choice === 'deny') await core.client.approvals.answer({ approvalId, answer: choice });
    else await vi.advanceTimersByTimeAsync(86_400_000);
    expect(await entries('pending')).toHaveLength(0);
    expect(await entries()).toHaveLength(0);
    expect(await cards()).toMatchObject([{ status: 'rejected' }]);
  },
);

it('L11: cannot restore a deleted proposal with a late answer', async () => {
  const { approvalId, id } = await pending();
  await core.client.memory.delete({ ids: [id] });
  await expect(
    core.client.approvals.answer({ approvalId, answer: 'allow-once' }),
  ).rejects.toMatchObject({ code: 'approval.already_resolved' });
  expect(await entries()).toHaveLength(0);
  expect(await entries('pending')).toHaveLength(0);
});

it.each(['auto-edit', 'full-access'] as const)(
  'L11: %s saves one clean agent fact, handles duplicates and never saves a prefix match',
  async (mode) => {
    core.state.agent(agentId).permissions.mode = mode;
    await play('/remembered ' + content);
    expect(await entries()).toEqual([]);
    expect((await play()).state).toBe('completed');
    expect((await play()).state).toBe('completed');
    expect(await entries()).toMatchObject([
      { kind: 'fact', source: 'agent', scope: 'agent', pinned: false, tainted: false },
    ]);
    expect((await cards())[0]).toMatchObject({
      status: 'saved',
      memoryId: (await entries())[0]!.id,
    });
  },
);

it.each(['plan', 'disabled'] as const)(
  'L11: %s refuses the request and shows no saved card',
  async (mode) => {
    const agent = core.state.agent(agentId);
    if (mode === 'plan') core.state.conversation(conversationId).permissionMode = 'plan';
    else agent.memoryEnabled = false;
    expect((await play()).state).toBe('failed');
    expect(await entries()).toEqual([]);
    expect(await entries('pending')).toEqual([]);
    expect(await cards()).toEqual([]);
  },
);

it('L11: validates the trimmed content length before admitting the run', async () => {
  for (const text of ['/remember  ', '/remember ' + 'a'.repeat(4001)])
    await expect(send(text)).rejects.toMatchObject({ code: 'memory.invalid' });
});

it('L11 §4.1: supersedes edited proposals, resolves the new version and closes its callback', async () => {
  const { approvalId, id } = await pending();
  const replacement = 'Only use SI units.';
  await core.client.memory.update({ id, patch: { title: replacement, content: replacement } });
  const [next] = (await core.client.approvals.list({ state: 'pending', kind: 'memory.write' }))
    .items;
  expect(next?.id).not.toBe(approvalId);
  expect(next?.details.rows).toContainEqual({
    labelKey: 'approval.memory.content',
    value: replacement,
  });
  await expect(
    core.client.approvals.answer({ approvalId, answer: 'allow-once' }),
  ).rejects.toMatchObject({ code: 'approval.already_resolved' });
  expect((await core.client.memory.get({ id })).status).toBe('pending');
  expect(await cards()).toMatchObject([
    { status: 'pending', approvalId: next!.id, text: replacement },
  ]);
  await core.client.approvals.answer({ approvalId: next!.id, answer: 'allow-once' });
  expect(await core.client.memory.get({ id })).toMatchObject({
    status: 'active',
    title: replacement,
    content: replacement,
  });
  expect(core.state.memoryProposals.size).toBe(0);
});

it.each(['clear', 'delete-agent'] as const)(
  'L11 §5.8: %s disarms the live decision',
  async (operation) => {
    const { approvalId } = await pending();
    const confirmName = core.state.agent(agentId).name;
    if (operation === 'clear') await core.client.memory.clear({ agentId, confirmName });
    else {
      await passLead(core);
      await core.client.agents.delete({ id: agentId, confirmName });
    }
    expect(core.state.memoryProposals.size).toBe(0);
    expect((await core.client.approvals.get({ approvalId })).state).toBe('cancelled');
    await expect(
      core.client.approvals.answer({ approvalId, answer: 'allow-once' }),
    ).rejects.toMatchObject({ code: 'approval.already_resolved' });
  },
);

it('L11 §5.2: avoids re-prompting for pending or recently rejected content and releases callbacks on disposal', async () => {
  const { approvalId } = await pending();
  await play();
  expect(await entries('pending')).toHaveLength(1);
  await core.client.approvals.answer({ approvalId, answer: 'deny' });
  expect(core.state.memoryProposals.size).toBe(0);
  await play();
  expect(await entries('pending')).toHaveLength(0);
  vi.spyOn(core.state.kernel, 'now').mockReturnValue(core.state.kernel.now() + 8 * 86_400_000);
  await play();
  expect(core.state.memoryProposals.size).toBe(1);
  core.dispose();
  expect(core.state.memoryProposals.size).toBe(0);
});

it('L07: stopping before the write and retrying does not replay an explicit request', async () => {
  const {
    value: { runId },
  } = await send('/remember ' + content);
  await vi.advanceTimersByTimeAsync(1000);
  await core.client.runs.stop({ runId });
  const { value: retry } = await core.client.runs.retry({ runId });
  await vi.advanceTimersByTimeAsync(20_000);
  expect((await core.client.runs.get({ id: retry.runId })).state).toBe('completed');
  expect(await entries()).toEqual([]);
  expect(await entries('pending')).toEqual([]);
  expect(await cards()).toEqual([]);
});

it('L11: refuses a fifty-first pending proposal', async () => {
  for (let n = 0; n < 50; n++) await play('/remember one line ' + n);
  const run = await play();
  expect(run.error?.code).toBe('memory.limit_reached');
  expect(await entries('pending')).toEqual([]);
  expect(core.state.memoryProposals.size).toBe(50);
});

it('L09: routes an explicit ask rule to the memory proposal without a second blocking decision', async () => {
  core.state.agent(agentId).permissions.mode = 'auto-edit';
  await core.client.guardrails.createRule({
    rule: { effect: 'ask', toolName: 'remember', matcher: { kind: 'tool' } },
  });
  const { approvalId } = await pending();
  const { items } = await core.client.approvals.list({ state: 'pending' });
  expect(items.filter((row) => row.runId !== null)).toHaveLength(1);
  expect((await core.client.approvals.get({ approvalId })).reasonCodes).toContain('rule_ask');
});

it('L11: charges at most 200 writes per agent per local day, including duplicate calls', async () => {
  core.state.agent(agentId).permissions.mode = 'auto-edit';
  for (let i = 0; i < 200; i++) {
    expect((await play()).state).toBe('completed');
  }
  expect((await play()).error?.code).toBe('memory.limit_reached');
  const tomorrow = core.state.kernel.now() + 86_400_000;
  vi.spyOn(core.state.kernel, 'now').mockReturnValue(tomorrow);
  expect((await play()).state).toBe('completed');
  expect(await entries()).toHaveLength(1);
});

const lesson = {
  name: 'read-notes',
  title: 'Read notes',
  description: 'Review notes',
  instructions: 'Synthetic private instructions for one revision.',
  scope: 'global' as const,
  tools: [],
  files: [],
};
const skillText = '/read-notes Keep item three.';

it('L12: the queue binds the available skill id and revision and never copies private instructions', async () => {
  const { value: skill } = await core.client.skills.create({ form: lesson });
  const run = await play(skillText);
  expect(run.steps).toMatchObject([{ kind: 'tool', toolName: 'load_skill', status: 'done' }]);
  const log = core.sim.sessions.log(conversationId);
  const queued = log.events.find((row) => row.runId === run.id && row.type === 'run.queued');
  expect(queued?.payload).toMatchObject({
    directive: { kind: 'skill', id: skill.id, version: skill.version },
  });
  expect(JSON.stringify(queued)).not.toContain('Keep item three');
  expect(JSON.stringify(log.events)).not.toContain(lesson.instructions);
  expect(JSON.stringify(await core.client.messages.list({ conversationId }))).not.toContain(
    lesson.instructions,
  );
});

it.each(['edited', 'disabled', 'opted-out'] as const)(
  'L12: a skill that is %s cannot execute after the command was queued',
  async (change) => {
    const {
      value: { id, version },
    } = await core.client.skills.create({ form: lesson });
    await send('first answer');
    const {
      value: { runId },
    } = await send(skillText);
    expect((await core.client.runs.get({ id: runId })).state).toBe('queued');
    if (change === 'edited')
      await core.client.skills.update({
        id,
        baseVersion: version,
        form: { ...lesson, instructions: 'A different instruction' },
      });
    if (change === 'disabled')
      await core.client.skills.setEnabled({ agentId, skillId: id, enabled: false });
    if (change === 'opted-out') core.state.skills.get(id).userInvocable = false;
    await vi.advanceTimersByTimeAsync(20_000);
    const result = await core.client.runs.get({ id: runId });
    expect(result).toMatchObject({ state: 'failed', error: { code: 'skill.not_available' } });
    expect(
      result.steps.some((step) => step.toolName === 'load_skill' && step.status === 'done'),
    ).toBe(false);
  },
);

it('L12: disabled skills and reserved commands do not run as skills', async () => {
  const {
    value: { id },
  } = await core.client.skills.create({ form: lesson });
  await core.client.skills.setEnabled({ agentId, skillId: id, enabled: false });
  await core.client.skills.create({ form: { ...lesson, name: 'task' } });
  for (const text of [skillText, '/task']) {
    const run = await play(text);
    expect(run.steps.some((step) => step.toolName === 'load_skill')).toBe(false);
  }
});

it.each(['deny', 'edited', 'unchanged'] as const)(
  'L09 §5.7: applies the decision to the approved version only (%s)',
  async (action) => {
    const {
      value: { id, version },
    } = await core.client.skills.create({ form: lesson });
    await core.client.guardrails.createRule({
      rule: { agentId, toolName: 'load_skill', matcher: { kind: 'tool' }, effect: 'ask' },
    });
    const run = await play(skillText);
    expect(run.state).toBe('waiting_approval');
    const [approval] = (await core.client.approvals.list({ state: 'pending', kind: 'tool' })).items;
    if (action === 'edited')
      await core.client.skills.update({
        id,
        baseVersion: version,
        form: { ...lesson, instructions: 'Replacement revision.' },
      });
    await core.client.approvals.answer({
      approvalId: approval!.id,
      answer: action === 'deny' ? 'deny' : 'allow-once',
    });
    await vi.advanceTimersByTimeAsync(20_000);
    const result = await core.client.runs.get({ id: run.id });
    if (action === 'unchanged') expect(result.state).toBe('completed');
    else {
      expect(result.state).toBe('failed');
      expect(result.error?.code).toBe(
        action === 'edited' ? 'skill.not_available' : 'guardrail.denied',
      );
    }
  },
);

it.each(['remember', 'load_skill'] as const)(
  'L07: the local script sees a completed %s result once and no private text',
  async (toolName) => {
    const providerId = seededConnectionId('ollama');
    const scripts = new MockScripts();
    Object.assign(core.state, { scripts });
    core.state.conversation(conversationId).providerConnectionId = providerId;
    await core.client.skills.create({ form: lesson });
    scripts.load(providerId, {
      strict: true,
      turns: [
        {
          when: { toolResultFor: toolName },
          stream: [{ text: 'After the tool.' }],
          usage: { input: 5, output: 3 },
        },
      ],
    });
    const run = await play(toolName === 'remember' ? '/remember ' + content : skillText);
    expect(run.state).toBe('completed');
    expect(scripts.calls(providerId)).toMatchObject([{ prompt: [{ role: 'tool', toolName }] }]);
    expect(run.steps).toMatchObject([
      { kind: 'tool', toolName, status: 'done' },
      { kind: 'model', status: 'done' },
    ]);
    const rows = (await core.client.messages.list({ conversationId })).items;
    expect(rows.flatMap((row) => row.blocks)).toContainEqual({
      type: 'text',
      markdown: 'After the tool.',
    });
    const calls = JSON.stringify(scripts.calls(providerId));
    expect(calls).not.toContain(lesson.instructions);
    expect(calls).not.toContain('Only use');
  },
);

it('L12: accepts the selected built-in identifier without interpreting it as a generated skill id', async () => {
  const builtin = (await core.client.chat.slashCommands({ conversationId })).find((row) =>
    row.id.startsWith('skl_builtin_'),
  );
  expect(builtin).toBeDefined();
  const run = await play(builtin!.name);
  expect(run.steps).toMatchObject([{ kind: 'tool', toolName: 'load_skill', status: 'done' }]);
  const event = core.sim.sessions
    .log(conversationId)
    .events.find((e) => e.runId === run.id && e.type === 'run.queued');
  expect(event?.payload.directive).toMatchObject({ kind: 'skill', id: builtin!.id });
});

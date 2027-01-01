import { expect, it } from 'vitest';
import { topicsOf } from '../../procedures';
import { createMockCore, fixtureId } from '..';
it('L07 AC 20: offers compact for capable runtimes and remember for all', async () => {
  const core = createMockCore({ params: new URLSearchParams('live=off') });
  const conversationId = fixtureId('cnv', 'dm-nova');
  const model = core.state.providers.models[0]!;
  core.state.conversation(conversationId).modelId = model.id;
  model.profile.runtime = 'native';
  const list = async () =>
    (await core.client.chat.slashCommands({ conversationId }))
      .filter((c) => !c.id.startsWith('skl_'))
      .map((c) => c.id);
  expect(await list()).toEqual([
    'clear',
    'compact',
    'remember',
    'model',
    'fork',
    'plan',
    'export',
    'help',
  ]);
  model.profile.runtime = 'copilot';
  expect(await list()).toEqual(['clear', 'remember', 'model', 'fork', 'plan', 'export', 'help']);
  expect(await core.client.context.usage({ conversationId })).toMatchObject({
    source: 'unknown',
    managedBy: 'copilot',
    usedTokens: null,
    categories: [],
    canCompact: false,
  });
  await expect(core.client.context.compact({ conversationId })).rejects.toMatchObject({
    code: 'context.unsupported_by_runtime',
  });
  for (const runtime of ['claude-cli', 'codex'] as const) {
    model.profile.runtime = runtime;
    expect(await list()).toContain('compact');
    const context = core.client.context;
    const query = { conversationId };
    expect(await context.usage(query)).toMatchObject({
      source: 'unknown',
      managedBy: runtime,
      canCompact: true,
      usedTokens: null,
      categories: [],
    });
    const log = core.sim.sessions.log(conversationId);
    core.sim.sessions.addMessage(log, { kind: 'user' }, [{ type: 'text', markdown: 'message' }]);
    const {
      value: { compactionId },
    } = await context.compact(query);
    const snapshot = await context.usage(query);
    expect(snapshot).toMatchObject({
      source: 'unknown',
      usedTokens: null,
      pendingCompaction: false,
    });
    expect(snapshot.lastCompaction).toBeUndefined();
    expect((await context.compactions(query)).items).toEqual([]);
    expect(log.events.some((e) => e.type === 'context.compacted')).toBe(false);
    const notice = log.messages.at(-1)?.message;
    expect(notice?.author).toEqual({ kind: 'system' });
    expect(notice?.notice).toEqual({
      kind: 'run',
      key: 'run.notice.context_compacted',
      params: { strategy: 'runtime' },
    });
    await expect(context.summary({ compactionId })).rejects.toMatchObject({
      code: 'context.no_summary',
    });
  }
  core.dispose();
});

it('L07 §5.10: lists only invocable, available skills of the lead and invalidates on edits', async () => {
  const core = createMockCore({ params: new URLSearchParams('live=off') });
  const conversationId = fixtureId('cnv', 'dm-nova');
  const agentId = fixtureId('agt', 'nova');
  const conversation = core.state.conversation(conversationId);
  const model = core.state.providers.models[0]!;
  conversation.modelId = model.id;
  model.profile.runtime = 'native';
  expect(conversation.leadAgentId).toBe(agentId);
  const list = () => core.client.chat.slashCommands({ conversationId });
  const form = {
    name: '1' + 's'.repeat(47),
    title: 'Guide',
    description: 'A'.repeat(210),
    scope: 'global' as const,
    instructions: 'Do not offer instructions as a command description',
    tools: [],
    files: [],
  };
  const { value: global } = await core.client.skills.create({ form });
  const { value: mine } = await core.client.skills.create({
    form: { ...form, name: 'only-mine', scope: 'agent', agentId },
  });
  const other = core.state.agents.find((row) => row.id !== agentId)!;
  await core.client.skills.create({
    form: { ...form, name: 'theirs', scope: 'agent', agentId: other.id },
  });
  await core.client.skills.create({ form: { ...form, name: 'unavailable', tools: ['todo'] } });
  for (const name of ['plan', 'review', 'task'])
    await core.client.skills.create({ form: { ...form, name } });
  core.state.skills.get(mine.id).userInvocable = false;
  expect((await list()).some((c) => c.id === mine.id)).toBe(false);
  expect(
    (await core.client.skills.effective({ agentId })).some((row) => row.skill.id === mine.id),
  ).toBe(true);
  core.state.skills.get(mine.id).userInvocable = true;
  const commands = await list();
  const skills = commands.filter((x) => x.id.startsWith('skl_'));
  expect(skills).toContainEqual({
    id: global.id,
    name: '/' + form.name,
    description: form.description.slice(0, 200),
  });
  expect(skills).toContainEqual({
    id: mine.id,
    name: '/only-mine',
    description: form.description.slice(0, 200),
  });
  expect(
    skills.some((c) => ['/theirs', '/unavailable', '/plan', '/task', '/review'].includes(c.name)),
  ).toBe(false);
  expect(skills.some((c) => c.id.startsWith('skl_builtin_'))).toBe(true);
  await core.client.skills.setEnabled({ agentId, skillId: global.id, enabled: false });
  expect((await list()).some((c) => c.id === global.id)).toBe(false);
  model.profile.runtime = 'claude-cli';
  expect((await list()).some((c) => c.id.startsWith('skl_'))).toBe(false);
  model.profile.runtime = 'native';
  conversation.origin = 'import';
  expect((await list()).some((c) => c.id.startsWith('skl_'))).toBe(false);
  expect(topicsOf('chat.slashCommands', { conversationId })).toEqual(
    expect.arrayContaining(['skills', 'tools', 'agents', 'conversation:' + conversationId]),
  );
  core.dispose();
});

it('L07 §5.10: limits only an explicit plan request with arguments and leaves the next run unchanged', async () => {
  const core = createMockCore({ params: new URLSearchParams('live=off') });
  const conversationId = fixtureId('cnv', 'dm-nova');
  async function mode(text: string) {
    const {
      value: { runId },
    } = await core.client.sessions.send({ conversationId, text, uploadIds: [], delivery: 'queue' });
    return (await core.client.runs.get({ id: runId })).permissionMode;
  }
  expect(await mode(' /plan\nCheck the scope')).toBe('plan');
  expect(await mode('/planet Neptune')).toBe('ask');
  expect(await mode('Continue')).toBe('ask');
  core.dispose();
});

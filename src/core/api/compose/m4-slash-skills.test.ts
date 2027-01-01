import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture } from './m4-fixture';
import { ask, done } from './m4-proposal-fixture';
const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
it('L07 §5.10: lists invocable skills of the live lead after built-ins without leaking bodies', async () => {
  const t = await desktop();
  const a = await t.chat();
  const b = await t.chat('Other');
  const menu = (conversationId: typeof a.conversationId) =>
    t.client.chat.slashCommands({ conversationId });
  const name = '7' + 'a'.repeat(47);
  const details = {
    title: 'Weekly plan',
    description: 'Review reports carefully. '.repeat(15),
    tools: [],
    files: [],
    instructions: 'Secret method.',
  };
  const own = (
    await t.client.skills.create({
      form: { ...details, name, scope: 'agent', agentId: a.agent.id },
    })
  ).value;
  const global = (
    await t.client.skills.create({ form: { ...details, name: 'my-report', scope: 'global' } })
  ).value;
  await t.client.skills.create({ form: { ...details, name: 'plan', scope: 'global' } });
  await t.client.skills.create({
    form: { ...details, name: 'needs-github', scope: 'global', tools: ['github'] },
  });
  const first = await menu(a.conversationId);
  expect(first.slice(0, 8).map((c) => c.name)).toEqual([
    '/clear',
    '/compact',
    '/remember',
    '/model',
    '/fork',
    '/plan',
    '/export',
    '/help',
  ]);
  expect(first[8]).toEqual({
    id: own.id,
    name: '/' + name,
    description: own.description.slice(0, 200),
  });
  expect(first.filter((c) => c.name === '/plan')).toHaveLength(1);
  expect(first.some((c) => c.name === '/needs-github')).toBe(false);
  expect(first.some((c) => c.id === global.id)).toBe(true);
  expect((await menu(b.conversationId)).some((c) => c.id === own.id)).toBe(false);
  await t.client.skills.setEnabled({ agentId: a.agent.id, skillId: global.id, enabled: false });
  expect((await menu(a.conversationId)).some((c) => c.id === global.id)).toBe(false);
  expect((await menu(b.conversationId)).some((c) => c.id === global.id)).toBe(true);
});

const library = (name: string) => ({
  name,
  scope: 'global' as const,
  title: name,
  description: 'Use for counting tasks.',
  instructions: 'Count the tasks.',
  files: [],
  tools: [],
});

it.each(['toggle', 'copy'])(
  'L10 AC 4, L12 AC 12 and 13: %s preserves a library opt-out across a stale window and restart',
  async (action) => {
    const t = await desktop();
    const { agent, conversationId } = await t.chat();
    const { skills } = t.client;
    const { value: a } = await skills.create({ form: library('count-first') });
    const { value: b } = await skills.create({ form: library('count-next') });
    const { id, rev } = await t.other.agents.get({ id: agent.id });
    const toggle = () => skills.setEnabled({ agentId: id, skillId: a.id, enabled: false });
    const patch = { disabledSkills: [b.name] };
    if (action === 'toggle') await toggle();
    else
      await skills.copy({
        id: a.id,
        title: 'Count my tasks',
        placement: { scope: 'agent', agentId: id },
        suffix: 'own',
      });
    await expect(t.other.agents.update({ id, rev, patch })).rejects.toMatchObject({
      code: 'db.conflict',
    });
    await toggle();
    await t.restart();
    expect(await t.client.agents.get({ id })).toMatchObject({
      disabledSkills: [a.name],
      rev: rev + 1,
    });
    const effective = (await t.client.skills.effective({ agentId: id })).map((s) => s.skill.name);
    const slash = (await t.client.chat.slashCommands({ conversationId })).map((s) => s.name);
    expect(effective).not.toContain(a.name);
    expect(effective).toContain(b.name);
    expect(slash).not.toContain('/' + a.name);
    expect(slash).toContain('/' + b.name);
    if (action === 'copy') expect(slash).toContain('/count-first-own');
    await ask(t, conversationId, [done]);
    const prompt = JSON.stringify((await t.calls())[0]?.['prompt']);
    expect(prompt).toContain(b.name + ': ' + b.description);
    expect(prompt).not.toContain(a.name + ': ' + a.description);
    const updated = await t.other.agents.update({ id, rev: rev + 1, patch });
    expect(updated.value).toMatchObject({ rev: rev + 2, ...patch });
    expect(await t.client.agents.get({ id })).toMatchObject({ rev: rev + 2, ...patch });
  },
);

it('L12 §5.9: only agents whose disabled names change get new revisions', async () => {
  const t = await desktop();
  const { agent } = await t.chat();
  const { agent: other } = await t.chat('Unaffected');
  const { agents, skills } = t.client;
  const { value: global } = await skills.create({ form: library('planning-guide') });
  const id = global.id;
  const baseline = await agents.get({ id: other.id });
  const { value: before } = await agents.update({
    id: agent.id,
    rev: agent.rev,
    patch: { disabledSkills: [global.name] },
  });
  const check = async (changes: number, ...disabledSkills: string[]) => {
    expect(await agents.get({ id: agent.id })).toMatchObject({
      rev: before.rev + changes,
      disabledSkills,
    });
    expect((await agents.get({ id: other.id })).rev).toBe(baseline.rev);
  };
  await skills.update({ id, baseVersion: 1, form: library('planning-guide') });
  await check(0, global.name);
  const renamed = library('later-guide');
  await skills.update({ id, baseVersion: 2, form: renamed });
  await check(1, renamed.name);
  await skills.delete({ id });
  await check(2);
  await skills.restore({ id });
  await check(3, renamed.name);
  await skills.move({ id, placement: { scope: 'agent', agentId: other.id } });
  await check(4);
});

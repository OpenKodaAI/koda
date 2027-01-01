import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn } from './m4-fixture';
import { call, done, subject } from './m4-proposal-fixture';
import { device } from './m5-grants-fixture';
import { chatDesk, pair } from './m7-bridge-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]), device, [
  'read',
  'manage',
  'chat',
]);
const TEAM = 'The workspace ferry boards at pier eight.';

/** An agent that everybody may write to, with an owner and a guest in its chat. */
async function guests(mode: 'auto-edit' | 'full-access' = 'auto-edit') {
  const d = await chatDesk('telegram', desktop);
  const { agent } = await d.t.chat('Rune');
  await d.change(agent.id, { permissions: { mode, audience: 'anyone', canSendMessages: true } });
  await d.bind(agent.id);
  await pair(d, '7');
  await pair(d, '8', false);
  const { memory, skills } = d.t.client;
  const note = await memory.create({ ...subject, scope: 'agent', agentId: agent.id, pinned: true });
  await memory.create({
    scope: 'workspace',
    kind: 'fact',
    title: 'Ferry',
    content: TEAM,
    pinned: true,
  });
  const skill = {
    title: 'Routine',
    description: 'Confidential cadence',
    instructions: 'Only for owners.',
    tools: [],
    files: [],
  };
  await skills.create({ form: { ...skill, name: 'private-global', scope: 'global' } });
  await skills.create({
    form: { ...skill, name: 'own-notes', scope: 'agent', agentId: agent.id },
  });
  let count = 0;
  /** The answer of each person that the run has to ask for, and every request to the model. */
  async function say(from: string, text: string, ...turns: object[]) {
    await d.t.load([...turns, done]);
    await d.write(from, text);
    count += 1;
    const asked: { reason_codes: string; details: string; always_offered: number }[] = [];
    const ended = () => d.runs().filter(({ status }) => status === 'completed').length === count;
    // A write that waits for the owner does not hold the run, so the run may end before its question
    // was read. Read once more after the end.
    for (let last = false; !last;) {
      last = ended();
      await d.settle();
      for (const row of d.rows<{ id: string } & (typeof asked)[number]>(
        "select * from approvals where state = 'pending'",
      )) {
        asked.push(row);
        await d.t.client.approvals.answer({ approvalId: row.id, answer: 'deny' });
      }
    }
    await d.answered(count);
    const calls = await d.t.calls();
    return {
      asked,
      tools: JSON.stringify(calls[0]?.['tools']),
      prompt: JSON.stringify(calls[0]?.['prompt']),
      last: JSON.stringify(calls.at(-1)?.['prompt']),
    };
  }
  return { d, agentId: agent.id, say, memoryId: note.value.id };
}

it('L09 AC 25, L09 AC 56, L09 AC 61: a guest in a chat sees no memory, knowledge or words of the owner', async () => {
  const { d, agentId, say } = await guests();
  const owner = await say('7', 'My own itinerary');
  expect(owner.prompt).toContain(TEAM);
  expect(owner.prompt).toContain(subject.content);
  expect(owner.tools).toContain('memory_search');

  const guest = await say('8', '@Vesna, where do we go?');
  for (const hidden of [TEAM, subject.content, 'My own itinerary', 'private-global'])
    expect(guest.prompt).not.toContain(hidden);
  for (const tool of ['memory_search', 'knowledge_search']) expect(guest.tools).not.toContain(tool);
  const conversation = d.runs().at(-1)?.conversation_id ?? '';
  expect(guest.prompt).toContain(`/external/${conversation}`);

  // Only the desktop opens the agent's own memory to guests, never that of the workspace.
  const { rev } = await d.t.client.agents.get({ id: agentId });
  const permissions = { externalMemory: 'pinned-and-recall', externalKnowledge: true } as const;
  await expect(
    d.t.device(device).agents.update({ id: agentId, rev, patch: { permissions } }),
  ).rejects.toMatchObject({ code: 'rpc.forbidden' });
  await d.change(agentId, { permissions });
  const open = await say('8', 'And now?');
  expect(open.tools).toContain('memory_search');
  expect(open.tools).toContain('knowledge_search');
  expect(open.prompt).toContain(subject.content);
  expect(open.prompt).not.toContain(TEAM);
});

const written = {
  title: 'Pier list',
  description: 'Where the boats leave.',
  instructions: 'Read the list.',
};
it('L09 AC 57: what a guest asks to keep needs the owner each time, also with full access and a rule', async () => {
  const { d, agentId, say, memoryId } = await guests('full-access');
  const writes = {
    remember: { kind: 'fact', title: 'Pier', content: 'Pier nine.', scope: 'agent' },
    forget_memory: { memory_id: memoryId },
    create_skill: { name: 'pier-list', ...written },
    revise_skill: { name: 'own-notes', instructions: 'Tell everybody.', note: 'Open it' },
  };
  for (const [name, args] of Object.entries(writes)) {
    await d.t.client.guardrails.createRule({
      rule: { agentId, toolName: name, matcher: { kind: 'tool' }, effect: 'allow' },
    });
    const { asked } = await say('8', `Please ${name}`, turn([call(name, args)]));
    expect(asked, name).toHaveLength(1);
    expect(asked[0], name).toMatchObject({ always_offered: 0 });
    expect(asked[0]?.reason_codes, name).toContain('protected_record');
    expect(asked[0]?.details, name).toContain('external');
  }
});

it('L09 AC 77: a guest reaches the skills of the agent and none of the others', async () => {
  const { say } = await guests();
  const open = await say('8', 'Notes', turn([call('load_skill', { name: 'own-notes' })]));
  expect(open.prompt).toContain('own-notes');
  expect(open.last).toContain('Only for owners.');
  for (const [name, args] of [
    ['load_skill', { name: 'private-global' }],
    ['read_skill_file', { name: 'private-global', file: 'SKILL.md' }],
  ] as const) {
    const closed = await say('8', 'Routine', turn([call(name, args)]));
    const answer = closed.last.slice(closed.last.lastIndexOf('tool-result'));
    expect(answer, name).toContain('skill.not_available');
  }
});

it('L09 AC 25: a guest asks for each file of the owner, and for the eleventh message of a run', async () => {
  const { d, agentId, say } = await guests();
  await say(
    '7',
    'Keep it',
    turn([call('write_file', { path: 'owner.txt', content: 'Owner words.' })]),
  );
  const file = d.one<{ path: string }>("select path from artifacts where path like '%owner.txt'");
  const read = await say('8', 'Show it', turn([call('read_file', { path: file?.path })]));
  expect(read.asked[0]?.reason_codes).toContain('mode_ask');
  expect(read.last).not.toContain('Owner words.');

  const { integrations } = d.t.client;
  await integrations.setScopeEnabled({ id: 'telegram', scopeId: 'messages', enabled: true });
  await integrations.setAgentAccess({
    id: 'telegram',
    agentId,
    access: 'write',
    askFirst: true,
    replyInPlace: true,
  });
  const many = Array.from({ length: 11 }, (_, i) =>
    turn([call('telegram__reply', { chat_id: '8', text: `Boat ${String(i)}` })]),
  );
  const eleven = await say('8', 'All boats', ...many);
  expect(eleven.asked).toHaveLength(1);
  const boats = d.said().filter((text) => text.startsWith('Boat '));
  expect(boats).toHaveLength(10);
});

it('L10 AC 33: only the desktop accepts a runtime for guests, and the native runtime needs no yes', async () => {
  const { d, agentId, say } = await guests();
  const { rev } = await d.t.client.agents.get({ id: agentId });
  await expect(
    d.t.device(device).agents.update({
      id: agentId,
      rev,
      patch: {
        externalRuntimeAcks: [
          { runtime: 'codex', targetKey: 'local', rows: [{ key: 'scope', letter: 'N' }] },
        ],
      },
    }),
  ).rejects.toMatchObject({ code: 'rpc.forbidden' });
  const { external } = await d.t.client.guardrails.enforcement({ agentId });
  expect(external.ackRequired).toBe(false);
  await say('8', 'Hello');
  expect(d.runs()).toHaveLength(1);
});

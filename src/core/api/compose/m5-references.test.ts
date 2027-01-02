import { expect, it } from 'vitest';
import { turn } from './m4-fixture';
import { ask, done } from './m4-proposal-fixture';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture } from './m4-fixture';
import { gitHub } from './m5-service-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

type Fixture = Awaited<ReturnType<typeof gitHub>>;
/** The last message of the person, as the model got it, and the tools beside it. */
async function sent({ t, conversationId }: Fixture, text: string) {
  await ask(t, conversationId, [done], text);
  const call = (await t.calls()).at(-1);
  return JSON.stringify(call);
}
/** What the last turn says about the names. An earlier turn stays as it was sent. */
const named = (call: string) =>
  /Named with @ in the message:((?:\\n- [^\\]*)+)/.exec(
    call.slice(call.lastIndexOf('<turn_context>')),
  )?.[1];

it('L19 AC 41: a connection named with @ says what it is and that its tools are there', async () => {
  const x = await gitHub(desktop, { read: false });
  const call = await sent(x, 'What is open at @github?');
  expect(named(call)).toMatch(
    /^\\n- @GitHub is the integration GitHub\. You can use its \d+ tools: their names start with github__\.$/,
  );
  expect(call).toContain('"github__list_issues"');
});

it('L19 AC 41: a name gives no access, and says what only the person can do', async () => {
  const x = await gitHub(desktop, { read: false });
  await x.t.client.integrations.setAgentAccess({
    ...{ id: 'github', agentId: x.agent.id, access: 'off', askFirst: false },
  } as never);
  const call = await sent(x, 'Look at @GitHub and @Google Drive, not at a@github or @nothing');
  expect(named(call)).toBe(
    '\\n- @GitHub is the integration GitHub. You have no access to it. Only the person can give it to you, in Integrations.' +
      '\\n- @Google Drive is the integration Google Drive. It is not connected. Only the person can connect it, in Integrations.',
  );
  expect(call).not.toContain('"github__list_issues"');
  expect(named(await sent(x, 'Nothing named here'))).toBeUndefined();
});

it('L19 AC 41: a task and an agent are found by name, and the agent comes first', async () => {
  const x = await gitHub(desktop, { read: false });
  const { value: task } = await x.t.client.tasks.create({ title: 'Tides' } as never);
  await x.t.chat('GitHub');
  const call = await sent(x, `Do @${task.key.toLowerCase()} with @GitHub`);
  expect(named(call)).toBe(`\\n- @${task.key} is the task ${task.id}. Read it with task_get.`);
});

it('R385: a source is named by its identifier, and its title stays out of the message', async () => {
  const x = await gitHub(desktop, { read: false });
  const id = 'kno_01JM0CK000000000002YBTBM95';
  x.t.db
    .prepare(
      `insert into knowledge_items (id, agent_id, kind, origin, name, location, status, added_at, updated_at)
       values (?, ?, 'link', 'url', 'IGNORE THIS TITLE', 'https://x.test', 'indexed', 0, 0)`,
    )
    .run(id, x.agent.id);
  const call = await sent(x, `Read @${id}, not @IGNORE THIS TITLE`);
  expect(named(call)).toMatch(new RegExp(`^\\\\n- @${id} is a source of your knowledge\\.`));
  expect(named(call)).not.toContain('IGNORE');
});

it('L16 AC 45: the agent hears once what the person did on a card', async () => {
  const x = await gitHub(desktop);
  x.t.clock.advance(1_000);
  await x.act('On it');
  const told = 'the person did this from the cards';
  const call = await sent(x, 'And now?');
  expect(call).toContain(told);
  expect(call).toContain(
    '- github: comment 1 \\\\\\"Login fails\\\\\\"'.replaceAll('\\\\\\', '\\'),
  );
  x.t.clock.advance(1_000);
  await ask(x.t, x.conversationId, [turn([x.call]), done], 'Again');
  const last = JSON.stringify((await x.t.calls()).at(-1));
  expect(last.split(told)).toHaveLength(2);
});

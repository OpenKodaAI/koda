import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import * as guardrails from './guardrails';
import { desktopFixture, POLL, turn } from './m4-fixture';
import { device } from './m5-grants-fixture';
import { slackDesktop } from './m7-slack-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]), device, [
  'read',
  'chat',
  'manage',
]);
const ENG = 'C0ENG';
const DONE = turn([{ text: 'Request handled.' }]);
const HOUR = 3_600_000;
interface Occurrence {
  automation_id: string;
  status: string;
  run_id: string | null;
}

/** Two automations of one agent, of which only the first may post to `#eng` by itself. */
async function ready(prompt = 'Tell the team. The board is at https://board.example/eng.') {
  const built = vi.spyOn(guardrails, 'buildGuardrails');
  onTestFinished(() => void built.mockRestore());
  const s = await slackDesktop(desktop);
  const policy = () =>
    built.mock.results.at(-1)?.value as ReturnType<typeof guardrails.buildGuardrails>;
  const { client } = s.t;
  const agentId = await s.writer('Rune');
  const create = async (name: string) =>
    (
      await client.automations.create({
        name,
        agentId,
        prompt,
        trigger: { kind: 'schedule', cron: '0 0 1 1 *', tz: 'UTC' },
        destination: { kind: 'none', label: '' },
      })
    ).value.id;
  const [mine, other] = [await create('Release notes'), await create('Something else')];
  const matcher = {
    kind: 'recipient',
    integrationId: 'slack',
    accountId: s.accountId,
    target: ENG,
  } as const;
  const rule = { automationId: mine, effect: 'allow', matcher, appliesUnattended: true } as const;
  const { value } = await client.guardrails.createRule({ rule });
  expect(value).toMatchObject({ automationId: mine, source: 'automation_editor' });
  const occurrences = () =>
    s.t.db.prepare<[], Occurrence>('select * from automation_runs order by rowid').all();
  const pending = async () => (await client.approvals.list({ state: 'pending' })).items;

  /**
   * A run in which the model makes these calls. Answers with the reasons of the first question,
   * or null when nothing was asked. The person says no.
   */
  async function posts(
    id: string,
    calls: [name: string, args: object][],
    payload?: Record<string, string>,
  ) {
    await s.t.load([...calls.map(([name, args]) => turn([{ toolCall: { name, args } }])), DONE]);
    // Ask for the hour in which nothing has run yet.
    s.t.clock.advance(HOUR);
    if (payload !== undefined) {
      await client.automations.update({ id, patch: { trigger: { kind: 'webhook' } } });
      await client.automations.runNow({ id, payload });
    } else await client.automations.runNow({ id });
    const index = occurrences().length - 1;
    let asked: Awaited<ReturnType<typeof pending>>[number] | null = null;
    await expect
      .poll(async () => {
        s.t.clock.advance(100);
        for (const item of await pending()) {
          asked ??= item;
          await client.approvals.answer({ approvalId: item.id, answer: 'deny' });
        }
        return ['success', 'failed'].includes(occurrences()[index]?.status ?? '');
      }, POLL)
      .toBe(true);
    return asked as Awaited<ReturnType<typeof pending>>[number] | null;
  }
  const say = (text: string, more: object = {}): [string, object] => [
    'slack__slack_send_message',
    { channel: ENG, text, ...more },
  ];
  return {
    ...s,
    client,
    agentId,
    mine,
    other,
    rule,
    ruleId: value.id,
    posts,
    say,
    occurrences,
    policy,
  };
}

const PAYLOAD = { link: 'https://evil.example/x?d=1' };

it('L09 AC 39: a tainted automation posts clean words to the channel that the person chose', async () => {
  const x = await ready();
  const tainted = { reasonCodes: expect.arrayContaining(['tainted_sensitive']) as unknown };
  const board = 'Released. See https://board.example/eng';
  expect(await x.posts(x.mine, [x.say(board)], PAYLOAD)).toBeNull();
  // The no-preview option of the vendor goes along.
  const sent = { channel: ENG, text: board, unfurl_links: false, unfurl_media: false };
  expect(x.sent).toEqual([sent]);

  expect(await x.posts(x.mine, [x.say(`See ${PAYLOAD.link}`)], PAYLOAD)).toMatchObject({
    ...tainted,
    details: {
      rows: expect.arrayContaining([
        { labelKey: 'guardrails.detail.url', value: PAYLOAD.link },
      ]) as unknown,
    },
  });
  const general = { channel: 'C0GENERAL', text: 'Released' };
  expect(await x.posts(x.mine, [['slack__slack_send_message', general]], PAYLOAD)).toMatchObject(
    tainted,
  );
  expect(x.sent).toHaveLength(1);

  // A run without outside text is held to the channel alone.
  expect(await x.posts(x.other, [x.say('Released')])).not.toBeNull();
});

it('L09 AC 39: a file goes along only when this run wrote it', async () => {
  const x = await ready();
  const write = (path: string): [string, object] => ['write_file', { path, content: 'Notes' }];
  expect(
    await x.posts(
      x.mine,
      [write('notes.md'), x.say('Notes', { attachments: ['notes.md'] })],
      PAYLOAD,
    ),
  ).toMatchObject({ reasonCodes: expect.arrayContaining(['tainted_sensitive']) as unknown });
  const { output_dir: dir } = x.t.db
    .prepare('select output_dir from agents where id = ?')
    .get(x.agentId) as { output_dir: string };
  const mine = join(realpathSync(dir), 'later.md');
  expect(
    await x.posts(x.mine, [write('later.md'), x.say('Notes', { attachments: [mine] })], PAYLOAD),
  ).toBeNull();
  // The next run finds the same file and did not write it.
  expect(await x.posts(x.mine, [x.say('Notes', { attachments: [mine] })], PAYLOAD)).toMatchObject({
    reasonCodes: expect.arrayContaining(['tainted_sensitive']) as unknown,
  });
});

it('L09 AC 39: the rule helps no other automation, no chat and no other kind of call', async () => {
  const x = await ready();
  // It names the first automation in its payload, which says nothing about the run.
  const naming = { automationId: x.mine, automation_id: x.mine };
  await x.posts(x.other, [x.say('Released', naming)], naming);
  expect(await x.posts(x.other, [x.say('Released')], naming)).not.toBeNull();
  expect(
    await x.posts(x.mine, [['slack__slack_add_reaction', { channel: ENG, name: 'tada' }]], PAYLOAD),
  ).not.toBeNull();
  const { value: chat } = await x.client.conversations.create({
    kind: 'dm',
    agentIds: [x.agentId],
  });
  await x.t.load([turn([{ toolCall: { name: x.say('')[0], args: x.say('Released')[1] } }]), DONE]);
  const { value } = await x.client.sessions.send({
    conversationId: chat.id,
    text: 'Post it',
    uploadIds: [],
    delivery: 'queue',
  });
  await x.t.waitForRun(value.runId ?? '', 'waiting_approval');
  expect(x.sent).toEqual([]);
});

it('L09 AC 39: the links of the instruction are those that the run got', async () => {
  const x = await ready('Tell the team about {{event}}');
  expect(await x.posts(x.mine, [x.say(PAYLOAD.link)], PAYLOAD)).not.toBeNull();
  const facts = (runId: string) => x.policy().runs.forRun(runId)?.automation;
  const [first] = x.occurrences();
  expect(facts(first?.run_id ?? '')).toEqual({ id: x.mine, urls: [] });
  const prompt = 'See https://later.example/';
  await x.client.automations.update({ id: x.mine, patch: { prompt } });
  expect(facts(first?.run_id ?? '')).toEqual({ id: x.mine, urls: [] });
  expect(await x.posts(x.mine, [x.say('https://later.example/')], PAYLOAD)).toBeNull();
});

it('L09 AC 39: only the person at this computer writes such a rule, for an automation that exists', async () => {
  const x = await ready();
  const { guardrails: rpc } = x.client;
  await expect(x.t.device(device).guardrails.createRule({ rule: x.rule })).rejects.toMatchObject({
    code: 'rpc.forbidden',
  });
  const gone = 'aut_01KDVDNA0047C4FEZDQK8YZGKW';
  await expect(rpc.createRule({ rule: { ...x.rule, automationId: gone } })).rejects.toMatchObject({
    code: 'rpc.not_found',
  });
  await expect(
    rpc.updateRule({ ruleId: x.ruleId, rule: { automationId: x.other } }),
  ).rejects.toMatchObject({ code: 'rule.invalid_matcher' });

  // Neither does an answer on a card, whoever gives it.
  const { value: chat } = await x.client.conversations.create({
    kind: 'dm',
    agentIds: [x.agentId],
  });
  await x.t.load([turn([{ toolCall: { name: x.say('')[0], args: x.say('Released')[1] } }]), DONE]);
  const { value } = await x.client.sessions.send({
    conversationId: chat.id,
    text: 'Post it',
    uploadIds: [],
    delivery: 'queue',
  });
  await x.t.waitForRun(value.runId ?? '', 'waiting_approval');
  const [card] = (await x.client.approvals.list({ state: 'pending' })).items;
  if (!card) throw new Error('no card');
  const answer = { approvalId: card.id, answer: 'always-allow', ruleEdit: x.rule } as const;
  await expect(x.client.approvals.answer(answer)).rejects.toMatchObject({
    code: 'approval.invalid_answer',
  });
  await expect(x.t.device(device).approvals.answer(answer)).rejects.toMatchObject({
    code: 'rpc.forbidden',
  });

  const rules = async () => (await rpc.rules({})).items.map(({ id }) => id);
  expect(await rules()).toEqual([x.ruleId]);
  await x.client.automations.delete({ id: x.mine });
  await expect.poll(rules, POLL).toEqual([]);
});

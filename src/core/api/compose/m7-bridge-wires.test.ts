import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn } from './m4-fixture';
import { call, done } from './m4-proposal-fixture';
import { bridgeDesk, chatDesk, discord, HOUR, pair, telegram } from './m7-bridge-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const says = (text: string) => turn([{ text }]);
const MINUTE = 60_000;
const PHONE = '4915100007';

async function gateway() {
  const d = await bridgeDesk(discord(), desktop);
  const { agent } = await d.t.chat('Rune');
  await d.bind(agent.id);
  const write = async (from: string, text: string, extra: object = {}) => {
    d.peer.write(from, text, extra);
    await d.settle();
  };
  await pair({ ...d, write }, '7');
  return { d, write };
}

it('L16 AC 32: after a cut Discord goes on with the session at its last sequence', async () => {
  const { d, write } = await gateway();
  await write('99', 'Hello?');
  expect(d.dropped()).toEqual({ unpaired: 1 });
  // READY, the code and the message of the stranger.
  const seen = 3;
  d.peer.line()?.end(1_006);
  await d.settle();
  expect(d.peer.open()).toBe(0);
  expect((await d.view()).state).toBe('connecting');
  await d.until(() => d.peer.open() === 1, 1_000);
  await d.settle();
  expect(d.peer.lines).toHaveLength(2);
  expect(d.peer.line()?.url).toContain('gateway-us-east1-b.discord.gg');
  expect(d.peer.resumed).toEqual([{ seq: seen }]);
  expect(d.peer.identified).toBe(1);
  await d.t.load([done]);
  await write('7', 'Still there?');
  await d.answered(1);
});

it('L16 AC 32: a session that Discord ended starts again and reads what it missed', async () => {
  const { d, write } = await gateway();
  await d.t.load([says('Heard.')]);
  await write('7', 'First');
  await d.answered(1);
  d.peer.line()?.end(4_009);
  await d.settle();
  await write('7', 'While away', { deaf: true });
  await write('99', 'Me too', { deaf: true });
  await d.t.load([says('Heard as well.')]);
  await d.until(() => d.said().includes('Heard as well.'), 1_000);
  expect(d.peer.identified).toBe(2);
  expect(d.peer.resumed).toEqual([]);
  expect(d.runs()).toHaveLength(2);
});

it('L16 AC 32: a heartbeat that nobody answers ends the connection, and it is resumed', async () => {
  const { d } = await gateway();
  d.peer.alive = false;
  await d.until(() => d.peer.lines.length === 2, 5_000);
  // Neither 1000 nor 1001, which would end the session.
  expect(d.peer.lines[0]?.left).toBe(4_900);
  d.peer.alive = true;
  await d.until(() => d.peer.resumed.length > 0, 1_000);
  expect(d.peer.identified).toBe(1);
});

it.each([4_004, 4_010, 4_011, 4_012, 4_013, 4_014])(
  'L16 AC 32: after %i Discord is not asked again',
  async (code) => {
    const { d } = await gateway();
    d.peer.line()?.end(code);
    await d.settle();
    expect((await d.view()).state).toBe('failed');
    for (let i = 0; i < 30; i += 1) {
      d.t.clock.advance(MINUTE);
      await d.settle();
    }
    expect(d.peer.lines).toHaveLength(1);
  },
);

it('L16 AC 32: Telegram says that another program reads the bot, and goes on after it', async () => {
  const d = await bridgeDesk(telegram(), desktop);
  const { agent } = await d.t.chat('Rune');
  d.peer.taken = true;
  await d.bind(agent.id);
  await d.settle();
  expect((await d.view()).state).toBe('conflict');
  const polls = d.peer.polls.length;
  d.t.clock.advance(29_000);
  await d.settle();
  expect(d.peer.polls).toHaveLength(polls);
  d.peer.taken = false;
  d.t.clock.advance(2_000);
  await d.settle();
  expect((await d.view()).state).toBe('online');
  // A group only reaches the bot whole when its privacy mode is off, so the drawer says it.
  expect((await d.view()).readsGroupMessages).toBe(false);
});

it('L16 AC 32: a token that Telegram revoked stops the polls and marks the account', async () => {
  const d = await bridgeDesk(telegram(), desktop);
  const { agent } = await d.t.chat('Rune');
  await d.bind(agent.id);
  d.peer.revoked = true;
  d.peer.wake();
  await d.settle();
  await d.until(() => d.one("select 1 from integration_accounts where status <> 'connected'"));
  await d.settle();
  const quiet = d.requests.length;
  d.t.clock.advance(HOUR);
  await d.settle();
  expect(d.requests).toHaveLength(quiet);
  expect(d.peer.open()).toBe(0);
});

it('L16 AC 32: a WhatsApp message to someone who wrote a day ago needs a template', async () => {
  const d = await chatDesk('whatsapp', desktop);
  const { agent, conversationId } = await d.t.chat('Rune', 'auto-edit');
  await d.change(agent.id, { permissions: { canSendMessages: true } });
  await d.bind(agent.id);
  await pair(d, PHONE);
  await d.t.load([done]);
  await d.write(PHONE, 'Hello');
  await d.answered(1);
  const { integrations } = d.t.client;
  const view = (await integrations.list({})).find(({ id }) => id === 'whatsapp');
  for (const { id: scopeId } of view?.scopes ?? [])
    await integrations.setScopeEnabled({ id: 'whatsapp', scopeId, enabled: true });
  await integrations.setAgentAccess({
    id: 'whatsapp',
    agentId: agent.id,
    access: 'write',
    askFirst: false,
  });
  const before = d.peer.sent.length;
  async function send(text: string): Promise<string> {
    await d.t.load([turn([call('whatsapp__send_text', { to: PHONE, text })]), done]);
    const { value } = await d.t.client.sessions.send({
      conversationId,
      text: `Tell them: ${text}`,
      uploadIds: [],
      delivery: 'queue',
    });
    const { runId } = value;
    await d.until(() => {
      const open = d.rows<{ id: string }>("select id from approvals where state = 'pending'");
      for (const { id } of open)
        void d.t.client.approvals.answer({ approvalId: id as never, answer: 'allow-once' });
      return d.one("select 1 from runs where id = ? and status = 'completed'", runId);
    });
    return JSON.stringify((await d.t.calls()).at(-1));
  }
  await send('Boats at nine');
  expect(d.said().slice(before)).toEqual(['Boats at nine']);
  d.t.clock.advance(25 * HOUR);
  expect(await send('Boats at ten')).toContain('integrations.whatsapp_template_required');
  expect(d.said().slice(before)).toEqual(['Boats at nine']);
});

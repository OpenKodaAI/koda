import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn } from './m4-fixture';
import { done } from './m4-proposal-fixture';
import { chatDesk, HOUR, lastRequest, pair, type VendorId } from './m7-bridge-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const GROUP = { chat: '5005' };

async function team(vendor: VendorId) {
  const d = await chatDesk(vendor, desktop);
  const { agent } = await d.t.chat('Rune');
  await d.change(agent.id, { permissions: { audience: 'anyone' } });
  await d.bind(agent.id);
  await pair(d, '7');
  await pair(d, '8', false);
  return { d, agentId: agent.id };
}

it.each(['telegram', 'discord'] as const)(
  'L18 AC 59, L06 AC 59, L09 AC 61: two people of one %s group have a conversation each',
  async (vendor) => {
    const { d } = await team(vendor);
    const { agent: other } = await d.t.chat('Vesna');
    await d.t.load([turn([{ text: 'Answer for A.' }])]);
    await d.write('7', 'The harbour code is heliotrope.', GROUP);
    await d.answered(1);
    // Someone without a pairing talks in the group as well.
    await d.write('99', 'I heard it is violet.', GROUP);
    expect(d.dropped()).toEqual({ unpaired: 1 });
    expect(d.runs()).toHaveLength(1);

    await d.t.load([turn([{ text: 'Answer for B.' }])]);
    await d.write('8', 'What did they say? @Vesna please look too.', GROUP);
    await d.answered(2);
    const [first, second] = d.runs();
    expect(second).toMatchObject({ instruction_source: 'external' });
    expect(first?.conversation_id).not.toBe(second?.conversation_id);
    expect(
      d.rows(
        "select external_thread_key as key from conversations where origin = 'bridge' order by rowid",
      ),
    ).toEqual(['7', '8'].map((id) => ({ key: `${d.accountId}:5005:${id}` })));
    // The text of the others is data between marks. The request is the sender's own.
    const { words, data, all } = await lastRequest(d);
    expect(words).toBe('What did they say? @Vesna please look too.');
    expect(data.trim().split('\n')).toEqual([
      'Person 7: The harbour code is heliotrope.',
      'Person 99: I heard it is violet.',
    ]);
    expect(all.split('heliotrope')).toHaveLength(2);
    expect(all).not.toContain('Answer for A.');
    expect(d.rows('select id from runs where agent_id = ?', other.id)).toEqual([]);

    // Each answer is a reply to the message of its own sender.
    const replies = d.peer.sent.slice(-2);
    expect(d.said().slice(-2)).toEqual(['Answer for A.', 'Answer for B.']);
    const targets = replies.map(({ json }) =>
      JSON.stringify(json['reply_parameters'] ?? json['message_reference']),
    );
    expect(new Set(targets).size).toBe(2);
    expect(JSON.stringify(replies)).toContain('5005');

    // Telegram gives no history, so the messages were kept. Discord was asked for its own.
    if (d.peer.vendor === 'discord') expect(d.peer.reads.at(-1)).toMatch(/^\?before=\d+&limit=20$/);
    else expect(d.requests.filter((line) => /history/i.test(line))).toEqual([]);
  },
);

it('L18 AC 59, L16 AC 35: only the newest twenty messages of the last day are shown', async () => {
  const { d } = await team('telegram');
  await d.write('99', 'yesterday word', GROUP);
  d.t.clock.advance(25 * HOUR);
  await d.until(() => d.peer.open() === 1);
  for (let i = 1; i <= 25; i += 1)
    await d.write(i % 2 ? '99' : '7'.repeat(3), `word-${String(i).padStart(2, '0')}`, GROUP);
  expect(d.runs()).toEqual([]);
  await d.t.load([done]);
  await d.write('8', 'Sum it up', GROUP);
  await d.answered(1);
  const { all } = await lastRequest(d);
  const shown = [...new Set([...all.matchAll(/word-(\d\d)/g)].map(([, n]) => Number(n)))];
  expect(shown).toEqual(Array.from({ length: 20 }, (_, i) => i + 6));
  expect(all).not.toContain('yesterday');

  await d.t.client.integrations.disconnectAccount({ id: 'telegram', accountId: d.accountId });
  await d.settle();
  expect(d.rows('select * from bridge_chat_buffer')).toEqual([]);
  expect(d.pairings()).toEqual([]);
  expect(d.peer.open()).toBe(0);
});

it('L06 AC 54: two messages of one thread are one conversation, and the desktop cannot continue it', async () => {
  const { d } = await team('telegram');
  await d.t.load([done, done, done]);
  await d.write('8', 'One');
  await d.answered(1);
  await d.write('8', 'Two');
  await d.answered(2);
  await d.write('8', 'Three', GROUP);
  await d.answered(3);
  const conversations = d.runs().map(({ conversation_id }) => conversation_id);
  expect(conversations[0]).toBe(conversations[1]);
  expect(conversations[2]).not.toBe(conversations[0]);
  await expect(
    d.t.client.sessions.send({
      conversationId: conversations[0] as `cnv_${string}`,
      text: 'Mine',
      uploadIds: [],
      delivery: 'queue',
    }),
  ).rejects.toMatchObject({ code: 'run.external_session_required' });
});

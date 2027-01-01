import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn } from './m4-fixture';
import { chatDesk, pair } from './m7-bridge-fixture';

/** What a chat does not lose, and what it does not give away (L18 §5.14, §7). */

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const says = (text: string) => turn([{ text }]);
const GROUP = { chat: '5005' };

async function desk() {
  const d = await chatDesk('telegram', desktop);
  const { agent } = await d.t.chat('Rune');
  await d.bind(agent.id);
  await d.until(() => d.peer.open() === 1);
  return { d };
}

it('L18 §7: a pairing code that a group could read pairs nobody any more', async () => {
  const { d } = await desk();
  const code = await d.code(true);
  // A wrong one says nothing about the right one and leaves it alone.
  await d.write('666', '/pair AAAAAAAA', GROUP);
  expect(d.said()).toEqual([]);
  await d.write('7', `/pair ${code}`, GROUP);
  await d.until(() => d.said().length === 1);
  expect(d.said()[0]).toMatch(/^This code no longer works/);
  await d.write('666', `/pair ${code}`);
  await d.settle();
  expect(d.pairings()).toEqual([]);
  await d.write('7', `/pair ${await d.code(true)}`);
  await d.until(() => d.pairings().length === 1);
});

it('L18 §5.14 rule 9: a deleted conversation has a successor at the next message', async () => {
  const { d } = await desk();
  await pair(d, '7');
  await d.t.load([says('One.')]);
  await d.write('7', 'First');
  await d.answered(1);
  const id = d.runs()[0]?.conversation_id as `cnv_${string}`;
  await d.t.client.conversations.delete({ id });
  await d.t.load([says('Two.')]);
  await d.write('7', 'Second');
  await d.answered(2);
  expect(d.said()).toContain('Two.');
  expect(d.runs().map((run) => run.conversation_id === id)).toEqual([true, false]);
  expect(d.rows('select 1 from bridge_inbox')).toEqual([]);
});

it('R4310: while the vendor told the account to wait, nothing at all is sent', async () => {
  const { d } = await desk();
  await pair(d, '7');
  const slow = () =>
    Response.json(
      { ok: false, parameters: { retry_after: 40 } },
      { status: 429, headers: { 'retry-after': '40' } },
    );
  d.peer.fail(slow);
  await d.t.load([says('One.')]);
  await d.write('7', 'First');
  await d.until(() => d.runs().some(({ status }) => status === 'completed'));
  await d.settle();
  const before = d.peer.sent.length;
  d.t.clock.advance(10_000);
  await d.write('8', `/pair ${await d.code(true)}`);
  await d.settle();
  expect(d.pairings()).toHaveLength(2);
  expect(d.peer.sent).toHaveLength(before);
  await d.until(() => d.said().includes('One.'), 1_000);

  // A note that was too fast makes the replies wait too.
  d.peer.fail(slow);
  await d.write('9', `/pair ${await d.code(true)}`);
  await d.settle();
  await d.t.load([says('Two.')]);
  await d.write('7', 'Second');
  await d.until(() => d.runs().filter(({ status }) => status === 'completed').length === 2);
  await d.settle();
  expect(d.said()).not.toContain('Two.');
  await d.until(() => d.said().includes('Two.'), 1_000);
});

it('R4737: a reply goes out after the wait, also when the timer fires a little early', async () => {
  const { d } = await desk();
  await pair(d, '7');
  const { clock } = d.t;
  const setTimer = clock.setTimer.bind(clock);
  // Node fires about one timer in ten while the wall clock is still a millisecond short.
  clock.setTimer = (ms, fn) => setTimer(ms === 40_000 ? ms - 1 : ms, fn);
  d.peer.fail(() =>
    Response.json(
      { ok: false, parameters: { retry_after: 40 } },
      { status: 429, headers: { 'retry-after': '40' } },
    ),
  );
  await d.t.load([says('One.')]);
  await d.write('7', 'First');
  await d.until(() => d.runs().some(({ status }) => status === 'completed'));
  await d.settle();
  expect(d.said()).not.toContain('One.');
  await d.until(() => d.said().includes('One.'), 1_000);
  expect(d.rows('select 1 from bridge_replies')).toEqual([]);
});

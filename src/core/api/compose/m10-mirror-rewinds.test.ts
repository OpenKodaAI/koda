import { describe, expect, it, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { mirrorPair, said } from './m10-mirror-fixture';

/** A host that is slow to go back, and a link that is quicker than it (L24b §5.24, §5.28). */

const slow = vi.hoisted(() => ({ at: 0, held: Promise.resolve() }));
vi.mock('../../engine/checkpoints/store', async (original) => {
  const real = await original<{ reviewRestore: (...asked: unknown[]) => Promise<unknown> }>();
  return {
    ...real,
    async reviewRestore(...asked: unknown[]) {
      slow.at += 1;
      await slow.held;
      return real.reviewRestore(...asked);
    },
  };
});

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
type Pair = Awaited<ReturnType<typeof pair>>;
const write = (content: string) => ({
  stream: [{ toolCall: { name: 'write_file', args: { path: 'note.txt', content } } }],
  usage: { input: 9, output: 3 },
});
const codeOf = (asked: Promise<unknown>) =>
  asked.then(
    () => 'done',
    (error: { code: string }) => error.code,
  );
const texts = async (h: Pair, conversationId: string) =>
  (await h.said(conversationId)).flatMap(({ branch, status, text }) =>
    branch === 'rewound' || status === 'deleted' || !text ? [] : [text],
  );

describe.skipIf(process.platform === 'win32')('a slow rewind', { timeout: 60_000 }, () => {
  it('R5334: a host that still goes back when its link returns is waited for, and nothing is cut', async () => {
    const h = await pair({ writes: true });
    await h.load([
      ...[write('one'), said('First done'), write('two'), said('Second done')],
      said('Other way'),
    ]);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'Write one');
    const toMessageId = await h.ask(conversationId, 'Write two');
    const before = h.mirror(conversationId);
    let goes = () => {};
    slow.at = 0;
    slow.held = new Promise((resolve) => (goes = resolve));
    const { sessions } = h.t.client;
    const asked = codeOf(sessions.rewind({ conversationId, toMessageId, files: 'restore' }));
    await h.until(() => slow.at).toBe(1);
    await h.away();
    expect(await asked).toBe('host.offline');
    await h.back();
    // The host is still at it, so a message would go to a session that is about to be over.
    expect(await codeOf(h.send(conversationId, 'Too early'))).toBe('conversation.busy');
    goes();
    await h.until(() => h.mirror(conversationId).id).not.toBe(before.id);
    await h.ask(conversationId, 'Another way');
    expect(await texts(h, conversationId)).toEqual([
      ...['Write one', 'First done', 'Another way', 'Other way'],
    ]);
    expect(h.mirror(conversationId).sync_state).toBe('live');
    expect(
      h.host.prepare("select count(*) from sessions where opened_reason = 'rewind'").pluck().get(),
    ).toBe(1);
  });
});

import { afterAll, describe, expect, it, vi } from 'vitest';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { POLL, sessionCores, started, type SessionCore } from './m9-session-fixture';
import { agentOf, ended, type Call } from './m9-tools-fixture';

/** What the chat and the inbox show of the screen (L23 §9), in a composed Core. */
const { sessionCore, close } = sessionCores(() => startFakeProviderServer([...defaultRoutes]));
afterAll(close);

type Card = Extract<MessageBlockEntity, { type: 'computer' }>;
const cards = async (t: SessionCore, conversationId: string): Promise<Card[]> => {
  const { items } = await t.client.messages.list({ conversationId, limit: 50 });
  return items.flatMap(({ blocks }) => blocks.filter((block) => block.type === 'computer'));
};
const use = (args: object): Call => ({ name: 'computer', args });

async function answer(t: SessionCore, value: 'allow-once' | 'deny') {
  const { id } = await t.drive(t.question());
  await t.client.approvals.answer({ approvalId: id, answer: value, clickAt: t.clock.now() });
}

describe('the block of a session (L23 §9)', () => {
  it('L23 §9: one block in the reply of its run, from the question to the end', async () => {
    const t = await sessionCore();
    const agent = await agentOf(t);
    const runId = await agent.run([use({ action: 'screenshot' }), use({ action: 'screenshot' })]);
    await t.drive(t.question());
    const [asking] = await cards(t, agent.conversationId);
    expect(asking).toMatchObject({
      kind: 'desktop',
      state: 'awaiting_approval',
      agentId: agent.agent.id,
    });
    expect(asking).not.toHaveProperty('lastFrame');

    await answer(t, 'allow-once');
    expect(await ended(t, runId)).toBe('completed');
    await vi.waitFor(async () => {
      expect(await cards(t, agent.conversationId)).toEqual([
        {
          ...asking,
          state: 'ended',
          endReason: 'completed',
          lastFrame: expect.stringMatching(/^blb_/) as string,
        },
      ]);
    }, POLL);
    // The picture is the one of the last action, and this computer may read it.
    const { items } = await t.client.computer.sessions.frames({
      computerSessionId: asking?.computerSessionId ?? '',
    } as never);
    const [card] = await cards(t, agent.conversationId);
    expect(card?.lastFrame).toBe(items.at(-1)?.frame);
    const blobId = card?.lastFrame;
    if (!blobId) throw new Error('no picture');
    expect((await t.client.blobs.read({ blobId, offset: 0, length: 16 })).mime).toBe('image/webp');
    // The text of the model stands beside it, in the same reply.
    const messages = await t.client.messages.list({
      conversationId: agent.conversationId,
      limit: 50,
    });
    const reply = messages.items.find(({ blocks }) =>
      blocks.some(({ type }) => type === 'computer'),
    );
    expect(reply?.blocks.map(({ type }) => type)).toContain('text');
  });

  it('L23 §9: a refused start says so in the block', async () => {
    const t = await sessionCore();
    const agent = await agentOf(t);
    const runId = await agent.run([use({ action: 'screenshot' })]);
    await answer(t, 'deny');
    await ended(t, runId);
    expect(await cards(t, agent.conversationId)).toMatchObject([
      { state: 'ended', endReason: 'stopped_by_user' },
    ]);
  });

  it('L23 §9: a pause and its end change the block in place', async () => {
    const t = await sessionCore();
    const [actor] = await t.runs(1);
    if (!actor) throw new Error('no run');
    const session = await started(t, actor);
    const card = async () => {
      const found = await cards(t, actor.conversationId);
      expect(found).toHaveLength(1);
      return found[0];
    };
    expect(await card()).toMatchObject({ state: 'active' });
    t.computer.sessions.pause(session.id, 'user_input');
    expect(await card()).toMatchObject({ state: 'paused', pausedBy: 'user_input' });
    await t.drive(t.client.computer.resume({ computerSessionId: session.id }));
    const resumed = await card();
    expect(resumed).toMatchObject({ state: 'active' });
    expect(resumed).not.toHaveProperty('pausedBy');
  });

  it('L23 §9: after a crash the block does not say that the session lives', async () => {
    const t = await sessionCore();
    const [actor] = await t.runs(1);
    if (!actor) throw new Error('no run');
    await started(t, actor);
    t.crash();
    const again = await sessionCore({ dataDir: t.dataDir });
    expect(await cards(again, actor.conversationId)).toMatchObject([
      { state: 'ended', endReason: 'failed' },
    ]);
  });

  it('L23 §9: a run without an open reply gets no block', async () => {
    const t = await sessionCore();
    const [actor] = await t.runs(1);
    if (!actor) throw new Error('no run');
    t.core.db.write(({ conn }) =>
      conn
        .prepare(
          "UPDATE messages SET status = 'complete' WHERE run_id = ? AND author_kind = 'agent'",
        )
        .run(actor.runId),
    );
    const session = await started(t, actor);
    expect(await cards(t, actor.conversationId)).toEqual([]);
    await t.drive(t.computer.sessions.end(session.id, 'completed'));
    expect(await cards(t, actor.conversationId)).toEqual([]);
  });

  it('L23 §9: a session that ends after its reply closed updates that reply', async () => {
    const t = await sessionCore();
    const [actor] = await t.runs(1);
    if (!actor) throw new Error('no run');
    const session = await started(t, actor);
    t.core.db.write(({ conn }) =>
      conn
        .prepare(
          "UPDATE messages SET status = 'complete' WHERE run_id = ? AND author_kind = 'agent'",
        )
        .run(actor.runId),
    );
    await t.drive(t.computer.sessions.end(session.id, 'completed'));
    expect(await cards(t, actor.conversationId)).toMatchObject([
      { state: 'ended', endReason: 'completed' },
    ]);
  });
});

describe('a page that waits for the person (L23 §5.8, L25 §5.2, §5.13)', () => {
  async function waiting() {
    const t = await sessionCore();
    const [actor] = await t.runs(1);
    if (!actor) throw new Error('no run');
    const session = await started(t, actor);
    // Shorter than what a desktop session has left.
    await t.client.settings.set({ key: 'computer.browser.takeOverMinutes', value: 5 });
    const over = t.computer.sessions
      .takeOver(session.id, {
        reasonKey: 'computer.takeover.captcha',
        reason: 'only-on-the-card',
        url: 'https://shop.test/check',
        signal: new AbortController().signal,
      })
      .then(
        () => 'done',
        () => 'ended',
      );
    await vi.waitFor(() => expect(t.status(actor.runId)?.status).toBe('waiting_input'), POLL);
    const inbox = async () =>
      (await t.client.inbox.list({ filter: 'all', limit: 50 })).items.filter(
        // Without the question of the start.
        ({ runId, approvalId }) => runId === actor.runId && approvalId === undefined,
      );
    const list = async () => (await t.client.needsYou.list({})).items;
    return { t, actor, session, over, inbox, list };
  }

  it('L25 §5.13: says what the page waits for and until when, and ends with the take-over', async () => {
    const { t, actor, session, over, inbox, list } = await waiting();
    const { takeover } = t.computer.sessions.get(session.id) ?? {};
    const title = { key: 'computer.takeover.captcha', params: { agent: expect.any(String) } };
    expect(await list()).toMatchObject([
      { runId: actor.runId, reason: 'input', title, expiresAt: takeover?.expiresAt },
    ]);
    const items = await inbox();
    expect(items).toMatchObject([
      { kind: 'decision', title, href: `/chat/${actor.conversationId}`, read: false },
    ]);
    expect(JSON.stringify(items)).not.toContain('only-on-the-card');
    expect(await cards(t, actor.conversationId)).toMatchObject([
      { state: 'taken_over', takeover: { ...takeover } },
    ]);

    await t.drive(t.client.computer.takeover.done({ computerSessionId: session.id }));
    expect(await t.drive(over)).toBe('done');
    expect(await list()).toEqual([]);
    expect(await inbox()).toMatchObject([{ read: true }]);
    const [card] = await cards(t, actor.conversationId);
    expect(card).toMatchObject({ state: 'active' });
    expect(card).not.toHaveProperty('takeover');
  });

  it('L23 AC 9: nobody comes, so the item becomes the one of a run that is held', async () => {
    const { t, session, over, inbox, list } = await waiting();
    const at = Date.parse(t.computer.sessions.get(session.id)?.takeover?.expiresAt ?? '');
    t.clock.advance(at - t.clock.now() + 1);
    expect(await t.drive(over)).toBe('ended');
    expect(await list()).toMatchObject([{ reason: 'expired', expiresAt: null }]);
    const items = await inbox();
    expect(items).toHaveLength(2);
    expect(items).toMatchObject(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'decision', read: true }),
        expect.objectContaining({
          kind: 'failed',
          read: false,
          count: 1,
          title: expect.objectContaining({ key: 'inbox.approval_expired' }) as object,
        }),
      ]) as never,
    );
  });

  it('L25 §5.13: a stop takes the question away', async () => {
    const { t, session, over, inbox, list } = await waiting();
    await t.drive(t.client.computer.stop({ computerSessionId: session.id }));
    expect(await t.drive(over)).toBe('ended');
    expect(await list()).toEqual([]);
    expect(await inbox()).toMatchObject([{ kind: 'decision', read: true }]);
  });

  it('L25 §5.13: a form of the same run keeps its own words', async () => {
    const t = await sessionCore();
    const [actor] = await t.runs(1);
    if (!actor) throw new Error('no run');
    const session = await started(t, actor);
    t.computer.sessions.pause(session.id, 'user_input');
    const act = t.computer.sessions
      .act(session.id, { class: 'observe', name: 'screenshot', params: {}, run: async () => 1 })
      .catch(() => undefined);
    await vi.waitFor(() => expect(t.status(actor.runId)?.status).toBe('waiting_input'), POLL);
    expect((await t.client.needsYou.list({})).items).toMatchObject([
      { title: { key: 'inbox.form' }, expiresAt: null },
    ]);
    await t.drive(t.client.computer.stop({ computerSessionId: session.id }));
    await t.drive(act);
  });
});

describe('a missing permission in the inbox (L25 §5.2)', () => {
  const item = async (t: SessionCore) =>
    (await t.client.inbox.list({ filter: 'all', limit: 50 })).items.filter(
      ({ title }) => 'key' in title && title.key === 'inbox.computer_permission',
    );

  it('L25 §5.2: a refused start tells it once, and the permission ends it', async () => {
    const t = await sessionCore();
    const agent = await agentOf(t);
    t.desk.facts.permissions = { screen: 'granted', accessibility: 'denied' };
    const twice = [use({ action: 'screenshot' }), use({ action: 'screenshot' })];
    await ended(t, await agent.run(twice));
    const [told, ...more] = await item(t);
    expect(more).toEqual([]);
    expect(told).toMatchObject({
      kind: 'failed',
      title: { params: { permission: 'accessibility', state: 'missing' } },
      href: '/settings/computer',
      count: 2,
      read: false,
    });

    // The other permission says nothing about this one.
    await t.client.computer.status({});
    expect(await item(t)).toMatchObject([{ read: false }]);
    t.desk.facts.permissions = { screen: 'granted', accessibility: 'granted' };
    await t.client.computer.status({});
    expect(await item(t)).toMatchObject([{ read: true }]);
  });

  it('L25 §5.2: a stale permission ends only with a test that passed', async () => {
    const t = await sessionCore();
    const agent = await agentOf(t);
    t.desk.facts.permissions = { screen: 'stale', accessibility: 'granted' };
    await ended(t, await agent.run([use({ action: 'screenshot' })]));
    expect(await item(t)).toMatchObject([
      { read: false, title: { params: { permission: 'screen', state: 'stale' } } },
    ]);
    // The flag of the system said granted before, too.
    t.desk.facts.permissions = { screen: 'granted', accessibility: 'granted' };
    await t.client.computer.status({});
    expect(await item(t)).toMatchObject([{ read: false }]);
    // The start of a session tests it.
    const runId = await agent.run([use({ action: 'screenshot' })], 'again');
    await answer(t, 'deny');
    await ended(t, runId);
    expect(await item(t)).toMatchObject([{ read: true }]);
  });

  it('L23 AC 25: the card tests the permissions and opens the settings of the system', async () => {
    const t = await sessionCore();
    const asked: boolean[] = [];
    const flags = { screen: 'stale', accessibility: 'granted' } as const;
    t.desk.platform.permissions = async ({ test }) => {
      asked.push(test);
      return flags;
    };
    const from = t.row<{ seq: number }>('SELECT max(change_seq) seq FROM change_feed')?.seq ?? 0;
    const { value } = await t.client.computer.permissions.check({});
    expect(value).toEqual(flags);
    expect(asked).toEqual([true]);
    // Every window shows what the test found.
    expect(
      t.row<{ n: number }>(
        "SELECT count(*) n FROM change_feed WHERE topic = 'computer' AND change_seq > cast(? AS INTEGER)",
        String(from),
      )?.n,
    ).toBe(1);

    t.desk.facts.answer = (method) =>
      method === 'computer.requestPermission'
        ? { openedSettings: true, relaunchRequired: true }
        : undefined;
    const opened = await t.client.computer.permissions.request({ kind: 'screen' });
    expect(opened.value).toEqual({ openedSettings: true, relaunchRequired: true });
    expect(t.desk.named('computer.requestPermission')).toMatchObject([
      { params: { kind: 'screen' } },
    ]);
  });
});

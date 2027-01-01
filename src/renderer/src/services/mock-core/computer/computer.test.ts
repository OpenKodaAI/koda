import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { createMockCore, type MockCore } from '..';
import type { InputOf } from '../../procedures';

type Approve = InputOf<'approvals.answer'>['answer'];
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('computer use of the mock Core (L23 §4.1)', () => {
  let core: MockCore;
  let client: KodaClient;
  let chat: InputOf<'sessions.send'>['conversationId'];

  beforeEach(async () => {
    vi.useFakeTimers();
    core = createMockCore({ params: new URLSearchParams('live=on') });
    ({ client } = core);
    const agent = core.state.agents[0];
    if (!agent) throw new Error('no agent');
    const made = await client.conversations.create({ kind: 'dm', agentIds: [agent.id] });
    chat = made.value.id;
  });
  afterEach(() => {
    core.dispose();
    vi.useRealTimers();
  });

  async function play(name: string) {
    await client.sessions.send({
      conversationId: chat,
      text: `fixture:${name}`,
      uploadIds: [],
      delivery: 'queue',
    });
    await wait(20_000);
  }
  const session = async () => {
    const [found] = (await client.computer.sessions.list({ conversationId: chat })).items;
    if (!found) throw new Error('no session');
    return found;
  };
  const ask = async () => (await client.approvals.list({})).items.find((row) => row.runId !== null);
  async function answer(answer: Approve, clickAt?: number) {
    const row = await ask();
    if (!row) throw new Error('nothing asks');
    await client.approvals.answer({
      approvalId: row.id,
      answer,
      ...(clickAt === undefined ? {} : { clickAt }),
    });
    await wait(20_000);
  }
  const blocks = () =>
    [...core.sim.sessions.all()]
      .filter((log) => log.conversationId === chat)
      .flatMap((log) => log.messages.flatMap(({ message }) => message.blocks));
  const allowScreen = async () => {
    await client.settings.set({ key: 'computer.desktop.enabled', value: true });
    await client.computer.permissions.request({ kind: 'accessibility' });
  };

  it('L23 §9: a page has a block, a class and a picture for each action, and its address', async () => {
    await play('browserPage');
    const live = await session();
    expect(live).toMatchObject({ state: 'awaiting_approval', kind: 'browser', actionCount: 2 });
    expect(live.url).toBe('https://example.com/invoices');
    expect((await ask())?.options).toEqual(['allow-once', 'allow-session', 'deny']);
    const work = blocks().find((block) => block.type === 'work');
    if (work?.type !== 'work') throw new Error('no work');
    expect(work.calls[0]).toMatchObject({ actionClass: 'navigate', frame: expect.any(String) });
    expect(blocks().find((block) => block.type === 'computer')).toMatchObject({
      computerSessionId: live.id,
      state: 'awaiting_approval',
    });
    const { items } = await client.computer.sessions.frames({ computerSessionId: live.id });
    expect(items.map((row) => row.class)).toEqual(['navigate', 'observe']);
    await answer('allow-session');
    expect(await session()).toMatchObject({ state: 'ended', endReason: 'run_ended' });
  });

  it('L23 §3.1: an action that the person denied is the last one, without a picture', async () => {
    await play('browserPage');
    const { id } = await session();
    const card = () => {
      const block = blocks().find(({ type }) => type === 'computer');
      return block?.type === 'computer' ? block.lastFrame : undefined;
    };
    const shown = card();
    expect(shown).toBeDefined();
    await answer('deny');
    const { items } = await client.computer.sessions.frames({ computerSessionId: id });
    expect(items.map(({ result, hadPicture }) => [result, hadPicture])).toEqual([
      ['ok', true],
      ['ok', true],
      ['denied', false],
    ]);
    expect(items.at(-1)?.frame).toBeNull();
    expect(card()).toBe(shown);
  });

  it('L23 §5.8: the first client sees the page and types, the second only the time', async () => {
    await play('takeOver');
    const { id, takeover } = await session();
    expect(takeover).toMatchObject({ reasonKey: 'computer.takeover.sign_in' });
    const needs = (await client.needsYou.list({})).items.find((row) => row.key.startsWith('run:'));
    expect(needs).toMatchObject({
      reason: 'input',
      title: { key: 'computer.takeover.sign_in' },
      expiresAt: takeover?.expiresAt,
    });
    const other = core.connect();
    const open = async (from: KodaClient) =>
      (await from.computer.takeover.view({ computerSessionId: id }))[Symbol.asyncIterator]();
    const [mine, theirs] = [await open(client), await open(other)];
    expect((await mine.next()).value).toMatchObject({ items: [{ jpeg: expect.any(String) }] });
    expect((await theirs.next()).value).toMatchObject({ items: [{ jpeg: null }] });
    const input = {
      computerSessionId: id,
      inputId: 'input-0001',
      event: { kind: 'text', text: 'hunter2' },
    } as const;
    await client.computer.takeover.input(input);
    await expect(other.computer.takeover.input(input)).rejects.toMatchObject({
      code: 'computer.not_taken_over',
    });
    expect(JSON.stringify([...core.state.computer.list(), blocks()])).not.toContain('hunter2');
    await client.computer.takeover.done({ computerSessionId: id });
    await wait(20_000);
    expect(await session()).toMatchObject({ state: 'ended', endReason: 'run_ended' });
    await expect(client.computer.takeover.done({ computerSessionId: id })).rejects.toMatchObject({
      code: 'computer.ended',
    });
  });

  it('R5225: the page asks the first client, its answer closes the question, and the second sees none', async () => {
    await play('takeOverAsk');
    const { id } = await session();
    const open = async (from: KodaClient) =>
      (await from.computer.takeover.view({ computerSessionId: id }))[Symbol.asyncIterator]();
    const [mine, theirs] = [await open(client), await open(core.connect())];
    const { value } = await mine.next();
    expect(value).toMatchObject({
      items: [{ dialog: { kind: 'confirm', text: 'Delete the draft?' } }],
    });
    const other = (await theirs.next()).value;
    expect(JSON.stringify(other)).not.toContain('Delete the draft?');
    const { items } = value as { items: { dialog?: { id: string } }[] };
    await client.computer.takeover.input({
      computerSessionId: id,
      inputId: 'input-0001',
      event: { kind: 'dialog', id: items[0]?.dialog?.id ?? '', accept: true },
    });
    const next = (await mine.next()).value;
    expect(next).toMatchObject({ items: [{ jpeg: expect.any(String) }] });
    expect(JSON.stringify(next)).not.toContain('dialog');
  });

  it('L23 AC 36: an answer while an agent has the screen needs the time of a click', async () => {
    await allowScreen();
    await play('screen');
    const question = await ask();
    expect(question?.options).toEqual(['allow-once', 'deny']);
    expect(question?.details.rows[0]?.labelKey).toBe('computer.desktop.start_warning');
    await answer('allow-once');
    expect(await session()).toMatchObject({ state: 'awaiting_approval', actionCount: 1 });
    await expect(answer('allow-once')).rejects.toMatchObject({ code: 'approval.injected_input' });
    await answer('allow-once', Date.now());
    expect(await session()).toMatchObject({ state: 'ended', endReason: 'run_ended' });
  });

  it('L23 §5.7: stopping under a question ends the session and the run goes on', async () => {
    await allowScreen();
    await play('screen');
    await answer('allow-once');
    expect((await client.computer.stop({})).value.stopped).toBe(1);
    await wait(20_000);
    expect(await session()).toMatchObject({ state: 'ended', endReason: 'stopped_by_user' });
    expect(await ask()).toBeUndefined();
    expect(core.sim.runs.active().some((run) => run.conversationId === chat)).toBe(false);
  });

  it('L25 §5.2: a missing permission is one item that opens the settings', async () => {
    await client.settings.set({ key: 'computer.desktop.enabled', value: true });
    await play('screen');
    const rows = (await client.inbox.list({ filter: 'failed' })).items;
    expect(rows.filter((row) => row.href === '/settings/computer')).toMatchObject([
      { title: { key: 'inbox.computer_permission' }, count: 2 },
    ]);
  });

  it('L23 §4.1: only a paused session resumes', async () => {
    await play('browserPage');
    const { id } = await session();
    await expect(client.computer.resume({ computerSessionId: id })).rejects.toMatchObject({
      code: 'computer.not_paused',
    });
    core.state.computer.pause(core.state.computer.need(id), 'user_input');
    expect((await session()).pausedBy).toBe('user_input');
    const { value } = await client.computer.resume({ computerSessionId: id });
    expect(value).toMatchObject({ state: 'active' });
    expect(value.pausedBy).toBeUndefined();
  });

  it('L23 §5.2: a profile that a browser uses cannot be cleared or deleted', async () => {
    const { value: profile } = await client.browser.profiles.create({ name: 'Work' });
    const [agent] = core.state.agents;
    if (agent) agent.permissions = { ...agent.permissions, browserProfile: profile.id };
    await play('browserPage');
    const refused = { code: 'browser.profile_in_use' };
    await expect(client.browser.profiles.delete({ id: profile.id })).rejects.toMatchObject(refused);
    await expect(client.browser.profiles.clearData({ id: profile.id })).rejects.toMatchObject(
      refused,
    );
    await client.computer.stop({});
    expect((await client.browser.profiles.delete({ id: profile.id })).value).toEqual({ ok: true });
  });
});

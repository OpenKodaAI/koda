import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  defaultRoutes,
  startFakeProviderServer,
  type FakeRoute,
} from '../../../../test/fake-provider-http';
import { mirrorPair, said } from './m10-mirror-fixture';

/** What a person asks of a conversation whose agent works on a host (L24b §5.24). */

const TIME = { timeout: 60_000 };
/** The vendor sells two models. */
const listed = (id: string) => ({ type: 'model', id, display_name: id, created_at: '2026-01-01' });
const models: FakeRoute = ({ method, path }) =>
  method === 'GET' && path.startsWith('/v1/models')
    ? {
        status: 200,
        json: { data: [listed('claude-fake-1'), listed('claude-fake-2')], has_more: false },
      }
    : undefined;
const pair = mirrorPair(() => startFakeProviderServer([models, ...defaultRoutes]));
type Pair = Awaited<ReturnType<typeof pair>>;

const write = (content: string) => ({
  stream: [{ toolCall: { name: 'write_file', args: { path: 'note.txt', content } } }],
  usage: { input: 9, output: 3 },
});
/** What a person reads of a conversation. A divider has no words. */
const texts = async (h: Pair, conversationId: string) =>
  (await h.said(conversationId)).flatMap(({ branch, status, text }) =>
    branch === 'rewound' || status === 'deleted' || !text ? [] : [text],
  );
/** The file that the tool wrote, in a folder of the host. */
function noteOf(h: Pair): string {
  const found = readdirSync(h.p.home, { recursive: true, encoding: 'utf8' });
  const [note] = found.filter((path) => path.endsWith('note.txt'));
  return join(h.p.home, note ?? 'nothing was written');
}

describe.skipIf(process.platform === 'win32')('commands on a mirror', TIME, () => {
  it('L24b AC 44: a rewind goes back in the log and in the files of the host', async () => {
    const h = await pair({ writes: true });
    await h.load([
      ...[write('one'), said('First done'), write('two'), said('Second done')],
      said('Other way'),
    ]);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'Write one');
    const second = await h.ask(conversationId, 'Write two');
    const before = h.mirror(conversationId);
    const note = noteOf(h);
    expect(readFileSync(note, 'utf8')).toBe('two');

    const { value } = await h.t.client.sessions.rewind({
      ...{ conversationId, toMessageId: second, files: 'restore' },
    });
    expect(value).toMatchObject({ composerText: 'Write two', restoredPaths: [note] });
    expect(readFileSync(note, 'utf8')).toBe('one');
    const after = h.mirror(conversationId);
    expect(after.id).toBe(value.sessionId);
    expect(after.id).not.toBe(before.id);
    expect(after.mirror_of).not.toBe(before.mirror_of);
    expect(await texts(h, conversationId)).toEqual(['Write one', 'First done']);

    await h.ask(conversationId, 'Another way');
    expect(await texts(h, conversationId)).toEqual([
      ...['Write one', 'First done', 'Another way', 'Other way'],
    ]);
    const heard = JSON.stringify((await h.calls()).at(-1));
    expect(heard).toContain('Write one');
    expect(heard).not.toContain('Write two');
  });

  it('L24b AC 44: a message deleted without a link is hidden at once and gone on both sides after', async () => {
    const h = await pair();
    await h.load([said('Noted')]);
    const conversationId = await h.talk();
    const secret = await h.ask(conversationId, 'A word I regret');
    await h.away();
    await h.t.client.messages.delete({ messageId: secret });
    expect(await texts(h, conversationId)).toEqual(['Noted']);

    await h.back();
    await h.until(() => JSON.stringify(h.logs(conversationId))).not.toContain('A word I regret');
    const { here, there } = h.logs(conversationId);
    expect(here).toEqual(there);
    expect(there.map(({ type }) => type)).toContain('message.deleted');
    expect(await texts(h, conversationId)).toEqual(['Noted']);
  });

  it('L24b AC 44: the queue of the host goes on after a failure', async () => {
    const h = await pair();
    await h.load([
      ...Array.from({ length: 6 }, () => ({ error: { kind: 'context_length' }, delayMs: 500 })),
    ]);
    const conversationId = await h.talk();
    const first = await h.send(conversationId, 'This fails');
    await h.until(() => h.run(first.runId!)).toMatchObject({ status: 'running' });
    const second = await h.send(conversationId, 'This waits');
    await h.until(() => h.run(first.runId!)).toMatchObject({ status: 'failed' });
    await h.until(() => h.hostRun(second.runId!)).toMatchObject({ state: 'accepted' });
    await h.until(() => h.run(second.runId!)).toMatchObject({ status: 'queued' });
    await h.load([said('My turn')]);
    await h.t.client.queue.continue({ conversationId });
    await h.until(() => h.run(second.runId!)).toMatchObject({ status: 'completed' });
    expect(await texts(h, conversationId)).toContain('My turn');
  });

  it('L24b AC 44: a fork starts a session of the host with the history up to its message', async () => {
    const h = await pair();
    await h.load([said('Alpha'), said('Beta'), said('From here')]);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'First');
    await h.ask(conversationId, 'Second');
    const [, alpha] = await h.said(conversationId);
    const before = h.mirror(conversationId);
    const fork = await h.t.client.conversations.fork({ fromMessageId: alpha!.id });
    const forked = fork.value.id;
    expect(await texts(h, forked)).toEqual(['First', 'Alpha']);
    expect(h.mirror(forked)).toMatchObject({ mirror_of: null });

    await h.ask(forked, 'Another end');
    const heard = JSON.stringify((await h.calls()).at(-1));
    for (const text of ['First', 'Alpha', 'Another end']) expect(heard).toContain(text);
    for (const text of ['Second', 'Beta']) expect(heard).not.toContain(text);
    expect(h.mirror(forked).mirror_of).not.toBe(before.mirror_of);
    expect(h.mirror(conversationId)).toEqual(before);
  });

  it('L24b AC 44: another model is the one of the next bundle only', async () => {
    const h = await pair();
    await h.load([said('One'), said('Two')]);
    const conversationId = await h.talk();
    const { runId: first } = await h.send(conversationId, 'With the first model');
    await h.until(() => h.run(first!)).toMatchObject({ status: 'completed' });
    const all = await h.t.client.providers.models({ connectionId: h.connectionId, kind: 'chat' });
    const other = all.find(({ id }) => id !== h.modelId)!;
    await h.t.client.providers.setModelEnabled({ modelId: other.id, enabled: true });
    await h.t.client.conversations.switchModel({
      ...{ id: conversationId, modelId: other.id, providerConnectionId: h.connectionId },
    });
    const { runId: second } = await h.send(conversationId, 'With the other');
    await h.until(() => h.run(second!)).toMatchObject({ status: 'completed' });
    const used = h.host.prepare('select id, model_id from runs order by rowid').all();
    expect(used).toEqual([
      { id: first, model_id: h.modelId },
      { id: second, model_id: other.id },
    ]);
  });

  it('L24b AC 44: a host whose contract is older than the command is not asked', async () => {
    const h = await pair();
    await h.load([said('Fine')]);
    const conversationId = await h.talk();
    const message = await h.ask(conversationId, 'Hello');
    Object.assign(h.p.cores().current(h.p.id)!, { contractVersion: '0.10.0' });
    const calls = h.linkCalls().length;
    await expect(
      h.t.client.sessions.rewind({ conversationId, toMessageId: message, files: 'keep' }),
    ).rejects.toMatchObject({ code: 'host.unsupported_operation' });
    expect(h.linkCalls().slice(calls)).not.toContain('hostlink.sessions.rewind');
    expect(await texts(h, conversationId)).toEqual(['Hello', 'Fine']);
  });

  it('L24b AC 44: a clear works without a link, and the next message starts another session', async () => {
    const h = await pair();
    await h.load([said('Old'), said('New')]);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'A walrus');
    const before = h.mirror(conversationId);
    await h.away();
    const { value } = await h.t.client.sessions.clear({ conversationId });
    expect(value.sessionId).not.toBe(before.id);
    await h.back();
    await h.ask(conversationId, 'After');
    const after = h.mirror(conversationId);
    expect(after.id).toBe(value.sessionId);
    const status = (id: string | null) =>
      h.host.prepare('select status from sessions where id = ?').pluck().get(id);
    await h.until(() => status(before.mirror_of)).toBe('closed');
    expect(status(after.mirror_of)).toBe('active');
    expect(JSON.stringify((await h.calls()).at(-1))).not.toContain('walrus');
  });

  it('L24b AC 44: steer, pause, resume and stop reach the run of the host, or say that it is away', async () => {
    const h = await pair();
    await h.load([
      { ...said('One'), delayMs: 60_000 },
      { ...said('Two'), delayMs: 60_000 },
    ]);
    const conversationId = await h.talk();
    const { runId: first } = await h.send(conversationId, 'Work');
    await h.until(() => h.run(first)).toMatchObject({ status: 'running' });
    const { runId: second } = await h.send(conversationId, 'Then this');
    await h.until(() => h.hostRunsOf(second)).toMatchObject([{ status: 'queued' }]);
    // The answer of the host is still on its way when its row is there.
    await h.until(() => h.hostRun(second)).toMatchObject({ state: 'accepted' });
    const { runs, sessions } = h.t.client;
    await runs.pause({ runId: second });
    await h.until(() => h.hostRunsOf(second)).toMatchObject([{ status: 'paused' }]);
    await h.until(() => h.run(second)).toMatchObject({ status: 'paused' });
    const steer = (text: string) =>
      sessions.send({ conversationId, text, uploadIds: [], delivery: 'steer' });
    await steer('Be quick');
    await h.until(() => JSON.stringify(h.logs(conversationId).here)).toContain('Be quick');

    await h.away();
    for (const asked of [steer('Lost'), runs.resume({ runId: second })])
      await expect(asked).rejects.toMatchObject({ code: 'host.offline' });
    await runs.stop({ runId: first });
    await h.back();
    await h.until(() => h.hostRunsOf(first)).toMatchObject([{ status: 'cancelled' }]);
    await runs.resume({ runId: second });
    await h.until(() => h.hostRunsOf(second)).not.toMatchObject([{ status: 'paused' }]);
    expect(JSON.stringify(h.logs(conversationId).there)).not.toContain('Lost');
  });

  it('L24b AC 44: a retry is a new run with the same input, and a reaction is on both sides', async () => {
    const h = await pair();
    await h.load([...Array.from({ length: 6 }, () => ({ error: { kind: 'context_length' } }))]);
    const conversationId = await h.talk();
    const { runId } = await h.send(conversationId, 'Try');
    await h.until(() => h.run(runId)).toMatchObject({ status: 'failed' });
    await h.load([said('This time')]);
    const { value } = await h.t.client.runs.retry({ runId });
    expect(value).toMatchObject({ rewound: false });
    expect(value.runId).not.toBe(runId);
    await h.until(() => h.run(value.runId)).toMatchObject({ status: 'completed' });
    const answer = (await h.said(conversationId)).find(({ text }) => text === 'This time')!;
    await h.t.client.messages.react({ messageId: answer.id, emoji: '👍', on: true });
    await h.until(() => h.logs(conversationId).here.at(-1)?.type).toBe('reaction.set');
    const { here, there } = h.logs(conversationId);
    expect(here).toEqual(there);
  });

  it('L25 AC 26: a message of a host is found, and gone with its conversation', async () => {
    const h = await pair();
    await h.load([said('The heron is by the pond')]);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'Where is it?');
    const found = async () => {
      const { groups } = await h.t.client.search.query({ q: 'heron' });
      return groups.flatMap(({ items }) => items);
    };
    expect(await found()).toMatchObject([{ href: expect.stringContaining(conversationId) }]);
    await h.t.client.conversations.delete({ id: conversationId });
    expect(await found()).toEqual([]);
    const rows = h.t.db
      .prepare('select count(*) from search_docs where ? in (parent_id, entity_id)')
      .pluck();
    expect(rows.get(conversationId)).toBe(0);
  });
});

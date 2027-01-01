import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { KodaError } from '../../kernel';
import { mirrorPair, replaced, said } from './m10-mirror-fixture';

/**
 * A link that breaks between what a host did and its answer, and a switch that turns while a run is
 * on its way (L24b §4.6, §5.24, §5.25).
 */

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
type Pair = Awaited<ReturnType<typeof pair>>;

const slow = (text: string) => ({ ...said(text), delayMs: 100 * 3_600_000 });
const write = (content: string) => ({
  stream: [{ toolCall: { name: 'write_file', args: { path: 'note.txt', content } } }],
  usage: { input: 9, output: 3 },
});
/** What a person reads of a conversation. */
const texts = async (h: Pair, conversationId: string) =>
  (await h.said(conversationId)).flatMap(({ branch, status, text }) =>
    branch === 'rewound' || status === 'deleted' || !text ? [] : [text],
  );
function noteOf(h: Pair): string {
  const found = readdirSync(h.p.home, { recursive: true, encoding: 'utf8' });
  return join(h.p.home, found.find((path) => path.endsWith('note.txt')) ?? 'nothing was written');
}
/** The link ends as soon as a row is there on the host, and before anybody can say so. */
function cutAfter(h: Pair, sql: string, ...values: string[]): void {
  const { db } = h.p.host.core;
  const real = db.write.bind(db);
  const spy = vi.spyOn(db, 'write').mockImplementation(((fn: never) => {
    const value: unknown = real(fn);
    if (db.conn.prepare(sql).get(...values)) {
      spy.mockRestore();
      h.p.server.link.cut({ refuse: true });
    }
    return value;
  }) as typeof db.write);
}
const gone = (h: Pair) => h.until(() => h.p.cores().current(h.p.id)).toBeUndefined();
const owed = (h: Pair, column: string): unknown =>
  JSON.parse(String(h.t.db.prepare(`select ${column} from host_sync`).pluck().get()));
const starts = (h: Pair) => h.linkCalls().filter((path) => path === 'hostlink.runs.start').length;
const statusThere = (h: Pair, runId: string) =>
  h.host.prepare('select status from runs where id = ?').pluck().get(runId);
/** The switch that this desktop engaged there before. It is off here now. */
async function engagedThere(h: Pair): Promise<void> {
  h.t.db.prepare("update host_sync set kill_switch_sent = 'engaged'").run();
  await h.p.cores().current(h.p.id)!.call.hostlink.killSwitch({ engaged: true });
}
const refusal = (asked: Promise<unknown>) =>
  asked.then(
    () => 'done',
    (error: { code: string }) => error.code,
  );

describe.skipIf(process.platform === 'win32')('answers that are lost', { timeout: 60_000 }, () => {
  it('L24b AC 45: a start whose answer was lost waits for the end of the kill switch', async () => {
    const h = await pair();
    await h.load([said('Once')]);
    const conversationId = await h.talk();
    await h.away();
    const { runId } = await h.send(conversationId, 'Only once');
    await h.loseRequest(runId);
    await h.t.client.guardrails.engageKillSwitch({});
    await h.back();
    await h.until(() => h.hostRun(runId)).toMatchObject({ state: 'outbox' });
    expect(h.hostRunsOf(runId)).toEqual([]);
    expect(h.run(runId)).not.toMatchObject({ status: 'failed' });
    const asked = starts(h);
    await h.t.client.guardrails.releaseKillSwitch({ confirm: true });
    // Nothing goes on by itself: a person lets it (R90, R5167).
    await h.until(() => h.run(runId)).toMatchObject({ status: 'paused' });
    expect(starts(h)).toBe(asked);
    await h.t.client.runs.resume({ runId });
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
    expect(await texts(h, conversationId)).toEqual(['Only once', 'Once']);
  });

  it('L24b AC 45: a run that meets the switch on its way waits, and goes once it is off', async () => {
    const h = await pair();
    await h.load([said('At last')]);
    const conversationId = await h.talk();
    // The host has it, and this desktop turned it off before the run came.
    await engagedThere(h);
    const { runId } = await h.send(conversationId, 'Go');
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
    expect(starts(h)).toBe(2);
    expect(await texts(h, conversationId)).toEqual(['Go', 'At last']);
  });

  it('L24b §5.25: a host that stays with the switch is asked twice, and not without an end', async () => {
    const h = await pair();
    const conversationId = await h.talk();
    replaced(h, 'runs', 'start', async (honest, input) => {
      await engagedThere(h);
      return honest(input);
    });
    const { runId } = await h.send(conversationId, 'Go');
    await h.until(() => starts(h) + (h.hostRun(runId)?.['state'] === 'outbox' ? 0 : 10)).toBe(2);
    await h.until(() => h.run(runId)).not.toMatchObject({ status: 'failed' });
    expect(starts(h)).toBe(2);
  });

  it('L24b AC 44: a rewind whose answer was lost is one, and the next message goes on from there', async () => {
    const h = await pair({ writes: true });
    await h.load([
      ...[write('one'), said('First done'), write('two'), said('Second done')],
      said('Other way'),
    ]);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'Write one');
    const second = await h.ask(conversationId, 'Write two');
    const before = h.mirror(conversationId);
    cutAfter(h, "select 1 from link_dedupe where kind = 'rewind'");
    const { sessions } = h.t.client;
    const back = () => sessions.rewind({ conversationId, toMessageId: second, files: 'restore' });
    expect(await refusal(back())).toBe('host.offline');
    expect(readFileSync(noteOf(h), 'utf8')).toBe('one');
    await gone(h);
    // Nobody here knows what the host did, so nothing is sent to a session that may be over.
    expect(await refusal(h.send(conversationId, 'Too early'))).toBe('host.offline');
    expect(owed(h, 'pending_rewinds')).toMatchObject([{ session: before.id, messageId: second }]);

    await h.back();
    await h.until(() => h.mirror(conversationId).id).not.toBe(before.id);
    expect(owed(h, 'pending_rewinds')).toEqual([]);
    expect(await texts(h, conversationId)).toEqual(['Write one', 'First done']);
    await h.ask(conversationId, 'Another way');
    expect(await texts(h, conversationId)).toEqual([
      ...['Write one', 'First done', 'Another way', 'Other way'],
    ]);
    expect(JSON.stringify((await h.calls()).at(-1))).not.toContain('Write two');
    expect(
      h.host.prepare("select count(*) from sessions where opened_reason = 'rewind'").pluck().get(),
    ).toBe(1);
  });

  it('L24b AC 44: a link that breaks after a rewind keeps the copy of the next session', async () => {
    const h = await pair();
    await h.load([said('One'), said('Two')]);
    const conversationId = await h.talk();
    const toMessageId = await h.ask(conversationId, 'First');
    await h.t.client.sessions.rewind({ conversationId, toMessageId, files: 'keep' });
    const next = h.mirror(conversationId);
    await h.away();
    await h.back();
    await h.until(() => h.mirror(conversationId).sync_state).toBe('live');
    await h.ask(conversationId, 'Another');
    expect(h.mirror(conversationId).id).toBe(next.id);
    expect(await texts(h, conversationId)).toEqual(['Another', 'Two']);
  });

  it('L24b §5.24: a rewind that the host never heard of does not happen later', async () => {
    const h = await pair();
    await h.load([said('One'), said('Two'), said('Three')]);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'First');
    const second = await h.ask(conversationId, 'Second');
    const before = h.mirror(conversationId);
    replaced(h, 'sessions', 'rewind', () => {
      h.p.server.link.cut({ refuse: true });
      throw new KodaError('host.offline');
    });
    const asked = h.t.client.sessions.rewind({
      conversationId,
      toMessageId: second,
      files: 'keep',
    });
    expect(await refusal(asked)).toBe('host.offline');
    await gone(h);
    await h.back();
    await h.until(() => owed(h, 'pending_rewinds')).toEqual([]);
    await h.ask(conversationId, 'Third');
    expect(h.mirror(conversationId).id).toBe(before.id);
    expect(await texts(h, conversationId)).toEqual([
      ...['First', 'One', 'Second', 'Two', 'Third', 'Three'],
    ]);
    expect(owed(h, 'pending_rewinds')).toEqual([]);
  });

  it('L24b AC 44: a word to a run whose answer was lost comes again as the same one', async () => {
    const h = await pair();
    await h.load([slow('Never')]);
    const conversationId = await h.talk();
    const { runId } = await h.send(conversationId, 'Work');
    await h.until(() => h.run(runId)).toMatchObject({ status: 'running' });
    cutAfter(h, "select 1 from link_dedupe where kind = 'control' and id glob 'steer-*'");
    const steer = (text: string) =>
      h.t.client.sessions.send({ conversationId, text, uploadIds: [], delivery: 'steer' });
    expect(await refusal(steer('Be quick'))).toBe('host.offline');
    await gone(h);
    await h.back();
    const { value } = await steer('Be quick');
    expect(value).toMatchObject({ disposition: 'steered', runId });
    await h.until(() => h.said(conversationId).then((all) => all.length)).toBeGreaterThan(1);
    // Two words that a person says one after the other are two.
    await steer('Be quick');
    await h
      .until(() => JSON.stringify(h.logs(conversationId).here).split('Be quick').length - 1)
      .toBe(2);
    expect(JSON.stringify(h.logs(conversationId).there).split('Be quick')).toHaveLength(3);
  });

  it('L24b §5.22: a run that this desktop does not know goes on', async () => {
    const h = await pair();
    await h.load([said('Kept'), slow('Never')]);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'First');
    const { runId } = await h.send(conversationId, 'Work');
    await h.until(() => h.run(runId)).toMatchObject({ status: 'running' });
    const mirror = h.mirror(conversationId);
    await h.away();
    // What an older copy of this desktop would know: nothing of the run and of its session.
    h.t.db.prepare('delete from host_runs where session_id = ?').run(mirror.id);
    h.t.db.prepare('update sessions set mirror_of = null where id = ?').run(mirror.id);
    h.t.db.prepare('update host_sync set runs_cursor = 0, remote_change_seq = 0').run();
    await h.back();
    await h.until(() => h.t.db.prepare('select runs_cursor from host_sync').pluck().get()).toBe(2);
    expect(statusThere(h, runId)).toBe('running');
    expect(owed(h, 'pending_closes')).toEqual([]);
    expect(h.linkCalls()).not.toContain('hostlink.sessions.close');
  });

  it('L24b AC 79: a conversation deleted before the host had answered is gone there too', async () => {
    const h = await pair();
    await h.load([slow('Never'), slow('Never')]);
    const deleted = async (lose: (runId: string) => Promise<void>) => {
      const conversationId = await h.talk();
      await h.away();
      const { runId } = await h.send(conversationId, 'Work');
      await lose(runId);
      await h.t.client.runs.stop({ runId: runId as never });
      await h.t.client.conversations.delete({ id: conversationId as never });
      // It can still be opened again for 30 days. After that the host is told that it is over.
      h.t.db.prepare('update conversations set deleted_at = 0 where id = ?').run(conversationId);
      h.t.db.prepare("update jobs set run_at = 0 where kind = 'conversations.purge'").run();
      h.t.clock.advance(60_000);
      await h.until(() => owed(h, 'pending_closes')).toEqual([{ run: runId }]);
      await h.back();
      await h.until(() => owed(h, 'pending_closes')).toEqual([]);
      return runId;
    };
    const taken = await deleted((runId) => h.loseAnswer(runId));
    await h.until(() => statusThere(h, taken)).toBe('cancelled');
    const marked = h.host.prepare('select delete_it from link_sessions').pluck();
    expect(marked.all()).toEqual([1]);
    // The other one never came there, and the host takes no note of it.
    const never = await deleted((runId) => h.loseRequest(runId));
    expect(h.hostRunsOf(never)).toEqual([]);
    expect(marked.all()).toEqual([1]);
  });
});

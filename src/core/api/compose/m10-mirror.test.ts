import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { mirrorPair, said } from './m10-mirror-fixture';

/** An agent that works on the Core of a host, seen from the desktop (L24b §4.5, §4.6). */

/** Two Cores and an SSH server start for each test. */
const TIME = { timeout: 60_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
describe.skipIf(process.platform === 'win32')('a conversation on a host', TIME, () => {
  it('sends the run, lends the key and brings the answer back', async () => {
    const h = await pair();
    await h.load([said('Ahoy')]);
    const conversationId = await h.talk();
    const { runId } = await h.send(conversationId, 'Who is there?');
    await h.until(() => h.run(runId!)).toMatchObject({ status: 'completed' });
    expect(await h.said(conversationId)).toMatchObject([
      { author: 'user', text: 'Who is there?' },
      { author: 'agent', text: 'Ahoy' },
    ]);
    expect(h.mirror(conversationId).sync_state).toBe('live');
    const { here, there } = h.logs(conversationId);
    expect(here).toEqual(there);
  });

  it('L24b AC 43: a message waits for its host and is shown once before and after', async () => {
    const h = await pair();
    await h.load([said('Ahoy')]);
    const conversationId = await h.talk();
    await h.away();
    const { runId } = await h.send(conversationId, 'Are you back?');
    await h.until(() => h.run(runId!)).toMatchObject({ status: 'held', hold_reason: 'offline' });
    const waiting = { author: 'user', text: 'Are you back?', pending: 'waiting' };
    expect(await h.said(conversationId)).toMatchObject([waiting]);
    expect(h.hostRun(runId!)).toMatchObject({ state: 'outbox', input_json: expect.any(String) });
    expect(h.hostRunsOf(runId!)).toEqual([]);

    await h.back();
    await h.until(() => h.run(runId!)).toMatchObject({ status: 'completed' });
    const seen = await h.said(conversationId);
    expect(seen).toMatchObject([
      { author: 'user', text: 'Are you back?' },
      { author: 'agent', text: 'Ahoy' },
    ]);
    expect(seen[0]).not.toHaveProperty('pending');
    expect(h.hostRun(runId!)).toMatchObject({ state: 'ended', input_json: null });
  });

  it('L24b AC 28: a run goes on while the desktop is away, and the copy catches up', async () => {
    const h = await pair();
    await h.load([said('Still here', { delayMs: 5_000 })]);
    const conversationId = await h.talk();
    const { runId } = await h.send(conversationId, 'Take your time');
    await h.until(() => h.run(runId!)).toMatchObject({ status: 'running' });
    await h.away();
    await h.until(() => h.mirror(conversationId).sync_state).toBe('behind');
    for (let ms = 0; ms < 60_000; ms += 1_000) {
      h.t.clock.advance(1_000);
      h.p.host.clock.advance(1_000);
    }
    await h.until(() => h.hostRunsOf(runId!)).toMatchObject([{ status: 'completed' }]);
    expect(h.run(runId!)).toMatchObject({ status: 'running' });

    await h.back();
    await h.until(() => h.run(runId!)).toMatchObject({ status: 'completed' });
    await h.until(() => h.mirror(conversationId).sync_state).toBe('live');
    const { here, there } = h.logs(conversationId);
    expect(here).toEqual(there);
    expect(here.map(({ seq }) => seq)).toEqual(here.map((_, i) => i + 1));
  });

  it('L24b AC 41: a stop during the dispatch reaches the host before anything else', async () => {
    const h = await pair();
    const conversationId = await h.talk();
    await h.away();
    const { runId } = await h.send(conversationId, 'Do not do this');
    await h.loseAnswer(runId!);
    expect(h.hostRun(runId!)).toMatchObject({ state: 'dispatching' });
    await h.t.client.runs.stop({ runId: runId! });
    expect(h.run(runId!)).toMatchObject({ status: 'cancelled' });
    const seen = h.linkCalls().length;
    const bundle: unknown = JSON.parse(
      h.host
        .prepare('select bundle_json from link_runs where run_id = ?')
        .pluck()
        .get(runId) as string,
    );

    await h.back();
    await h.until(() => h.hostRunsOf(runId!)).toMatchObject([{ status: 'cancelled' }]);
    const calls = h.linkCalls().slice(seen);
    expect(calls.find((name) => name.startsWith('hostlink.'))).toBe('hostlink.hello');
    expect(calls.filter((name) => name.startsWith('hostlink.'))[1]).toBe('hostlink.runs.control');
    // Its name is used up: the same start once more does nothing.
    await expect(
      h.p
        .cores()
        .current(h.p.id)!
        .call.hostlink.runs.start({ bundle: bundle as never }),
    ).rejects.toMatchObject({ code: 'host.run_tombstoned' });
    expect(h.linkCalls()).not.toContain('hostlink.runs.credentials');
    expect(h.hostRunsOf(runId!)).toHaveLength(1);
  });

  it('L24b AC 42: a start whose answer was lost is asked again, and the host has one run', async () => {
    const h = await pair();
    await h.load([said('Once')]);
    const conversationId = await h.talk();
    await h.away();
    const { runId } = await h.send(conversationId, 'Only once');
    await h.loseAnswer(runId!);
    await h.back();
    await h.until(() => h.run(runId!)).toMatchObject({ status: 'completed' });
    expect(h.host.prepare('select count(*) as n from sessions').get()).toEqual({ n: 1 });
    expect(await h.said(conversationId)).toMatchObject([{ text: 'Only once' }, { text: 'Once' }]);
  });
});

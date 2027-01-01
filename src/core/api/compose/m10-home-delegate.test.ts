import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { calls, homeOf, newId, teamOf, workersOf, type Pair } from './m10-home-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';

/** `delegate` of a run on a host that has no link then (L19 §5.4, L24b §5.32, L06 row 31b). */

const TIME = { timeout: 60_000 };
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const later = (turn: object, delayMs = MINUTE) => ({ ...turn, delayMs });
const ask = (more: object) => calls(['delegate', { instruction: 'Look for the colour.', ...more }]);

/** The host works on something, its link goes away, and only then its model answers. */
async function alone(h: Pair, turns: object[], at?: string) {
  const home = homeOf(h);
  await h.load([later(turns[0]!), ...turns.slice(1)]);
  const run = await home.starts('Work', at);
  await h.away();
  h.p.host.clock.advance(MINUTE);
  return { ...run, home, workers: workersOf(h) };
}
/** Another Core starts on the host. The script of the fake model is gone with the old one. */
async function again(h: Pair, turns: object[]) {
  const before = h.p.host;
  h.p.kill();
  const back = h.back();
  await expect.poll(() => h.p.host !== before, { interval: 1, timeout: 8_000 }).toBe(true);
  await Promise.all([h.load(turns), back]);
}
const held = (h: Pair) =>
  homeOf(h).onHost<{ status: string; hold_reason: string | null }>(
    'select status, hold_reason from runs order by rowid',
  );

describe.skipIf(process.platform === 'win32')('a worker that waits for the desktop', TIME, () => {
  it('L06 AC 60: holds its caller, over a restart, until the desktop says what it found', async () => {
    const h = await pair();
    const { target, team } = await teamOf(h);
    const { home, runId } = await alone(
      h,
      [ask({ agent_id: target, wait: true }), said('It is green'), said('Thanks')],
      team,
    );
    await h.until(() => held(h)).toEqual([{ status: 'held', hold_reason: 'home' }]);
    const [call] = home.results(runId);
    expect(call).toMatchObject({ tool: 'delegate', status: 'running', text: '' });
    expect(home.waiting()).toMatchObject([{ call_id: call!.callId, service: 'delegate' }]);

    await again(h, [said('It is green'), said('Thanks')]);
    await h.until(() => home.hostStatus(runId)).toBe('completed');
    const [after] = home.results(runId);
    expect(after).toMatchObject({ callId: call!.callId, status: 'done' });
    expect(after!.text).toContain('It is green');
    expect(workersOf(h).here()).toMatchObject([{ agent_id: target, detached: 0 }]);
  });

  it('L06 AC 60: lets its caller go on when nobody came for as long as a question waits', async () => {
    const h = await pair();
    const { target, team } = await teamOf(h);
    const { home, runId, workers } = await alone(
      h,
      [ask({ agent_id: target, wait: true }), said('Without it'), said('Late')],
      team,
    );
    await h.until(() => held(h)).toEqual([{ status: 'held', hold_reason: 'home' }]);
    let waited = 0;
    while (held(h)[0]!.hold_reason === 'home' && waited < 100 * HOUR) {
      h.p.host.clock.advance(MINUTE);
      waited += MINUTE;
    }
    // As long as a question of a run that nobody watches (L09 §5.6).
    expect(waited).toBeGreaterThanOrEqual(30 * MINUTE);
    expect(waited).toBeLessThan(32 * MINUTE);
    await h.until(() => home.hostStatus(runId)).toBe('completed');
    const [call] = home.results(runId);
    expect(JSON.parse(call!.text)).toMatchObject({ status: 'deferred', callId: call!.callId });
    // It is asked for all the same, and for nobody who waits.
    await h.back();
    await h.until(() => workers.here()).toMatchObject([{ agent_id: target, detached: 1 }]);
    await h.until(() => workers.here()[0]?.state).toBe('finished');
  });

  it('L24b AC 111: started for a caller that did not wait, it does not end with it', async () => {
    const h = await pair();
    const { target, team } = await teamOf(h);
    const { home, runId, workers } = await alone(
      h,
      [
        ask({ agent_id: target }),
        later(said('On my own'), 5_000),
        later(said('It is green'), 40_000),
      ],
      team,
    );
    await h.until(() => home.results(runId)[0]?.status).toBe('done');
    const [call] = home.results(runId);
    expect(JSON.parse(call!.text)).toEqual({ status: 'deferred', callId: call!.callId });
    await h.back();
    await h.until(() => workers.there()[0]?.state).toBe('running');
    expect(workers.owed()).toMatchObject([{ call_id: call!.callId, detached: 1 }]);
    expect(workers.there()).toMatchObject([{ detached: 1, agent_id: target }]);
    expect(home.hostStatus(runId)).toBe('running');
    h.p.host.clock.advance(5_000);
    await h.until(() => h.run(runId)?.status).toBe('completed');
    expect(workers.there()[0]!.state).toBe('running');
    // This computer hears of it with the next page.
    await h.until(() => workers.here()[0]?.state).toBe('running');
  });

  it('L19 AC 28: replayed when its caller is over, it starts once and shows a card and a notice', async () => {
    const h = await pair();
    const { target, team } = await teamOf(h);
    const { home, runId, workers } = await alone(
      h,
      [ask({ agent_id: target }), said('On my own'), said('It is green')],
      team,
    );
    await h.until(() => home.hostStatus(runId)).toBe('completed');
    h.t.clock.advance(2 * HOUR);
    h.p.host.clock.advance(2 * HOUR);
    await h.back();
    await h.until(() => workers.here()[0]?.state).toBe('finished');
    const [worker] = workers.here();
    expect(worker).toMatchObject({ detached: 1, agent_id: target, parent_run_id: runId });
    // It is paid by the tree of its caller.
    expect(worker!.root_run_id).toBe(runId);
    await h
      .until(() => workers.cards(team))
      .toMatchObject([{ event: 'finished', detached: true, summary: 'It is green' }]);
    const notices = () =>
      home.all("select 1 from inbox_items where title_key = 'inbox.detached_worker_finished'");
    await h.until(notices).toHaveLength(1);
    await h.away();
    await h.back();
    expect(workers.here()).toHaveLength(1);
    expect(workers.owed()).toMatchObject([{ state: 'delivered' }]);
  });

  it('L19 AC 28: three days later a person decides, and then it is the worker of the agent that was named', async () => {
    const h = await pair();
    const { target, team } = await teamOf(h);
    const { home, runId, workers } = await alone(
      h,
      [ask({ agent_id: target }), said('On my own'), said('It is green')],
      team,
    );
    await h.until(() => home.hostStatus(runId)).toBe('completed');
    h.t.clock.advance(72 * HOUR);
    h.p.host.clock.advance(72 * HOUR);
    await h.back();
    await h.until(() => home.kept()).toMatchObject([{ outcome: 'needs_user' }]);
    expect(home.all("select 1 from events where name = 'worker.deferred_waiting'")).toHaveLength(1);
    expect(workers.here()).toEqual([]);
    // The daily list of the fake vendor came in, which has no sizes.
    h.t.db
      .prepare("update models set profile_json = json_set(profile_json, '$.contextWindow', 131072)")
      .run();
    // What the person sees names the call, and that is what the answer needs.
    const waiting = async () => (await h.t.client.inbox.list({ filter: 'needs-you' })).items;
    await expect.poll(waiting).toHaveLength(1);
    const [item] = await waiting();
    expect(item).toMatchObject({
      ...{ variant: 'deferred-worker', actions: [{ id: 'run-now' }, { id: 'discard' }] },
      ...{
        detail: expect.stringContaining('Look for the colour') as string,
        href: `/chat/${team}`,
      },
      deferred: { hostId: h.p.id, callId: home.kept()[0]!.call_id },
    });
    await h.t.client.hosts.resolveDeferred({ ...item!.deferred!, action: 'apply' });
    await expect.poll(async () => (await h.t.client.needsYou.count({})).count).toBe(0);
    await h.until(() => workers.here()[0]?.state).toBe('finished');
    const [worker] = workers.here();
    // It has its own budget now, as the person started it.
    expect(worker).toMatchObject({ detached: 1, agent_id: target, root_run_id: worker!.run_id });
  });

  it('L19 AC 29: recorded by a run that had less, it starts tainted and with no more than that', async () => {
    const h = await pair({ writes: true });
    const home = homeOf(h);
    await h.load([later(said('Slowly'), 24 * HOUR)]);
    const { runId } = await home.starts();
    const run = { rootRunId: runId as `run_${string}`, runId: runId as `run_${string}` };
    const answer = await home.raw.workers.start({
      ...{ ...run, callId: newId('stp'), tool: 'delegate', input: { instruction: 'Look.' } },
      replay: {
        ...{ seq: 1, recordedAt: h.t.clock.now(), taint: 'tainted', sources: [{ kind: 'web' }] },
        ...{ instructionSource: 'agent', unattended: true, mode: 'ask' },
        chainDepth: 0,
      },
    });
    expect(answer).toMatchObject({ result: { status: 'worker', where: 'host' } });
    const [worker] = workersOf(h).here();
    expect(
      home.one('select permission_mode, unattended from runs where id = ?', worker!.run_id),
    ).toEqual({ permission_mode: 'ask', unattended: 1 });
    expect(
      home.one<{ state: string }>(
        'select state from session_taint where session_id = ?',
        worker!.session_id,
      ).state,
    ).toBe('tainted');
  });
});

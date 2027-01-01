import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { describe, expect, it, vi } from 'vitest';
import { turn } from './m4-fixture';
import { BOOT_STABLE_AFTER_MS } from './types';
import { after, calls, teamDesktop, says, type ChannelDesktop } from './m7-channels-fixture';

const desktop = teamDesktop(() => startFakeProviderServer([...defaultRoutes]));

/**
 * L19 §6: the Core is killed between the commit that queues a run and its dispatch, and started
 * again. Every way to start a run goes on once, and only once.
 */

const wrk = (d: ChannelDesktop, index = 0) => d.workers()[index]?.worker_id as `run_${string}`;
const agt = (id: string) => id as `agt_${string}`;

async function team(d: ChannelDesktop) {
  const [ada, bob, cleo] = [await d.agent('Ada'), await d.agent('Bob'), await d.agent('Cleo')];
  return { ada, bob, cleo, id: await d.channel([ada, bob, cleo]) };
}
const queued = (d: ChannelDesktop) =>
  d.rows<{ id: string; start_key: string | null; started_at: number | null }>(
    "select id, start_key, started_at from runs where status = 'queued'",
  );

/** Nothing is dispatched from here on; the runs at work go on. */
function freeze(d: ChannelDesktop) {
  d.runs.scheduler.stop();
  vi.spyOn(d.runs.scheduler, 'pass').mockReturnValue([]);
}

/** Runs a boot that broke at once does not resume by itself (L01 §5.2). */
const stable = (d: ChannelDesktop) => d.t.clock.advance(BOOT_STABLE_AFTER_MS + 1_000);

async function crash(d: ChannelDesktop, turns: object[]) {
  await d.t.restart(true);
  await d.t.load(turns);
  await d.settled();
}

/** The lead at work, with a scheduler that dispatches nothing after it. */
async function leadAlone(d: ChannelDesktop, id: string, name: string, args: object) {
  await d.t.load([
    { ...calls('Plan the regatta', name, args), delayMs: 1_000 },
    after(name, 'It is on its way.'),
  ]);
  const sent = await d.send(id, 'Plan the regatta');
  await d.until(
    () => d.rows("select 1 from runs where id = ? and status = 'running'", sent.runId)[0],
  );
  freeze(d);
  d.t.clock.advance(1_000);
  return sent;
}

describe('killed between commit and dispatch', () => {
  it('L19 AC 7: an assigned worker starts at the next boot, once', async () => {
    const d = await desktop();
    const { id, bob } = await team(d);
    const sent = await leadAlone(d, id, 'channel_assign', {
      agentId: bob,
      instruction: 'Measure the wind',
      synthesize: true,
    });
    await d.until(
      () => d.rows("select 1 from runs where id = ? and status = 'completed'", sent.runId)[0],
    );
    expect(queued(d)).toMatchObject([{ start_key: expect.stringMatching(/^assign:/) }]);
    await crash(d, [says('Measure the wind', '14 knots.'), says('trigger payload', 'Sail.')]);
    expect(d.workers()).toMatchObject([{ state: 'finished', summary: '14 knots.' }]);
    expect(d.rows("select status from runs where start_key like 'assign:%'")).toEqual([
      { status: 'completed' },
    ]);
  });

  it('L19 AC 7: a queued follow-up starts at the next boot, once', async () => {
    const d = await desktop();
    const { id, bob } = await team(d);
    await d.t.load([
      calls('Plan the regatta', 'channel_assign', {
        agentId: bob,
        instruction: 'Measure the wind',
        synthesize: true,
      }),
      after('channel_assign', 'Bob is on it.'),
      { ...says('Measure the wind', '14 knots.'), delayMs: 1_000 },
    ]);
    const sent = await d.send(id, 'Plan the regatta');
    await d.until(() => d.workers()[0]?.state === 'running');
    await d.until(
      () => d.rows("select 1 from runs where id = ? and status = 'completed'", sent.runId)[0],
    );
    freeze(d);
    d.t.clock.advance(1_000);
    await d.until(() => queued(d)[0]);
    expect(queued(d)).toMatchObject([{ start_key: `followup:${sent.messageId}:1` }]);
    await crash(d, [says('trigger payload', 'We can sail.')]);
    expect(d.rows("select status from runs where start_key like 'followup:%'")).toEqual([
      { status: 'completed' },
    ]);
    expect((await d.prompts()).at(-1)).toContain('14 knots.');
    expect(d.rows('select state, followup_round from channel_requests')).toEqual([
      { state: 'settled', followup_round: 1 },
    ]);
  });

  it('a transferred request is answered by its target after the next boot', async () => {
    const d = await desktop();
    const { id, cleo } = await team(d);
    const sent = await leadAlone(d, id, 'channel_transfer', {
      agentId: cleo,
      note: 'Boats are yours',
    });
    await d.until(
      () => d.rows("select 1 from runs where id = ? and status = 'completed'", sent.runId)[0],
    );
    expect(queued(d)).toMatchObject([{ start_key: `transfer:${sent.messageId}` }]);
    await crash(d, [says('trigger payload', 'There are 23 boats.')]);
    expect(d.workers()).toMatchObject([
      { agent_id: cleo, origin: 'mention', state: 'finished', summary: 'There are 23 boats.' },
    ]);
    expect((await d.prompts()).at(-1)).toContain('Boats are yours');
  });

  it('a mentioned member answers after the next boot, behind the answer that was cut off', async () => {
    const d = await desktop();
    const { id, bob, cleo } = await team(d);
    stable(d);
    await d.t.load([{ ...says('how many boats', '23.'), delayMs: 60_000 }]);
    const first = await d.send(id, '@Cleo, how many boats?');
    await d.until(() => d.workers()[0]?.state === 'running');
    await d.send(id, '@Bob, how is the wind?');
    expect(queued(d)).toHaveLength(1);
    await crash(d, [says('how many boats', '23.'), says('[Cleo]: ', '14 knots.')]);
    expect(d.workers()).toMatchObject([
      { agent_id: cleo, state: 'finished', run_id: first.runId },
      { agent_id: bob, state: 'finished' },
    ]);
    const prompt = (await d.prompts()).at(-1) ?? '';
    expect(prompt).toContain('how is the wind?');
    expect(d.rows('select state from channel_requests')).toEqual([
      { state: 'settled' },
      { state: 'settled' },
    ]);
  });

  it('a delegated worker starts at the next boot, and its caller gets the result', async () => {
    const d = await desktop();
    const { id, bob } = await team(d);
    const args = { agent_id: bob, instruction: 'Measure the wind' };
    stable(d);
    const sent = await leadAlone(d, id, 'delegate', args);
    await d.until(() => queued(d)[0]);
    expect(queued(d)).toMatchObject([{ start_key: expect.stringMatching(/^delegate:/) }]);
    await crash(d, [
      says('Measure the wind', '14 knots.'),
      // The caller reads that its call was cut off and makes it again: it is the same worker.
      { when: { toolResultFor: 'delegate' }, ...turn([{ toolCall: { name: 'delegate', args } }]) },
      after('delegate', 'Bob says 14 knots.'),
    ]);
    expect(d.workers()).toMatchObject([
      { state: 'finished', summary: '14 knots.', parent_run_id: sent.runId },
    ]);
    expect(d.rows('select status from runs where id = ?', sent.runId)).toEqual([
      { status: 'completed' },
    ]);
    expect((await d.prompts()).at(-1)).toContain('14 knots.');
  });

  it('a continued and a reassigned worker start at the next boot', async () => {
    const d = await desktop();
    const { id, bob, cleo } = await team(d);
    await d.t.load([
      calls('Plan the regatta', 'channel_assign', {
        agentId: bob,
        instruction: 'Measure the wind',
      }),
      after('channel_assign', 'Bob is on it.'),
      { ...says('Measure the wind', '14 knots.'), delayMs: 60_000 },
    ]);
    await d.send(id, 'Plan the regatta');
    await d.until(() => d.workers()[0]?.state === 'running');
    const workerId = wrk(d);
    await d.t.client.workers.stop({ workerId });
    expect(d.workers()).toMatchObject([{ state: 'stopped' }]);
    freeze(d);
    const continued = await d.t.client.workers.continue({ workerId, text: 'Near the pier' });
    await d.t.restart(true);
    freeze(d);
    expect(d.workers()[0]).toMatchObject({ worker_id: workerId, run_id: continued.value.runId });
    const next = await d.t.client.workers.reassign({ workerId, agentId: agt(cleo) });
    await crash(d, [says('Measure the wind', '9 knots.')]);
    expect(d.workers()).toMatchObject([
      { worker_id: workerId, agent_id: bob, state: 'cancelled' },
      { worker_id: next.value.workerId, agent_id: cleo, state: 'finished', summary: '9 knots.' },
    ]);
  });
});

it('L19 AC 15: after a restart an interrupted worker shows stopped and can be continued', async () => {
  const d = await desktop();
  const { id, bob } = await team(d);
  await d.t.client.settings.set({ key: 'runs.autoResume', value: 'off' });
  await d.t.load([
    calls('Plan the regatta', 'channel_assign', { agentId: bob, instruction: 'Measure the wind' }),
    after('channel_assign', 'Bob is on it.'),
    { ...says('Measure the wind', '14 knots.'), delayMs: 60_000 },
  ]);
  await d.send(id, 'Plan the regatta');
  await d.until(() => d.workers()[0]?.state === 'running');
  const session = d.workers()[0]?.session_id;
  await d.t.restart(true);
  expect(d.workers()).toMatchObject([{ state: 'stopped' }]);
  const { items } = await d.t.client.messages.list({ conversationId: id as `cnv_${string}` });
  expect(items.flatMap((m) => m.blocks.filter((b) => b.type === 'worker'))).toMatchObject([
    { event: 'stopped' },
  ]);
  await d.t.load([says('Continue the work', '14 knots after all.')]);
  await d.t.client.workers.continue({ workerId: wrk(d) });
  await d.settled();
  expect(d.workers()).toMatchObject([
    { state: 'finished', summary: '14 knots after all.', session_id: session },
  ]);
});

it('L19 AC 15: a worker that a person stopped stays stopped over a restart', async () => {
  const d = await desktop();
  const { id, bob } = await team(d);
  stable(d);
  await d.t.load([
    calls('Plan the regatta', 'channel_assign', { agentId: bob, instruction: 'Measure the wind' }),
    after('channel_assign', 'Bob is on it.'),
    { ...says('Measure the wind', '14 knots.'), delayMs: 60_000 },
  ]);
  await d.send(id, 'Plan the regatta');
  await d.until(() => d.workers()[0]?.state === 'running');
  await d.t.client.workers.stop({ workerId: wrk(d) });
  await d.t.restart(true);
  await d.settled();
  expect(d.workers()).toMatchObject([{ state: 'stopped' }]);
});

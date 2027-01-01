import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { expect, it } from 'vitest';
import type { HomeAnswer } from '../../work/hosts';
import { says, teamDesktop } from './m7-channels-fixture';
import { hostDesktop, HOUR } from './m7-host-fixture';
import { hostRuns } from './m7-host-callers-fixture';
import { taskBoard } from './m7-task-fixture';

/**
 * Callers on a host (L19 §5.4). The run of the caller is a copy, as the link keeps it. Who may start
 * what, with which authority and for whose money is decided by the real engine.
 */

const team = teamDesktop(() => startFakeProviderServer([...defaultRoutes]));
const DAY = 24 * HOUR;

async function desktop() {
  const x = await hostDesktop(() => taskBoard(team));
  const [ada, bob, eve] = [await x.agent('Ada'), await x.agent('Bob'), await x.agent('Eve')];
  const channel = await x.d.channel([ada, bob]);
  const there = hostRuns(x.t, x.host);
  const worker = () => {
    const [first, ...more] = x.d.workers();
    expect(more).toEqual([]);
    return first as (typeof first & object) & { detached: number };
  };
  return {
    ...x,
    ada,
    bob,
    eve,
    channel,
    there,
    worker,
    /** A run of Ada on the host, in the channel. */
    begin: (more: Parameters<typeof there.begin>[1] = {}) =>
      there.begin(ada, { conversationId: channel, ...more }),
    placed: () => x.host.state.placed.map(({ where, detached }) => ({ where, detached })),
    /** The link comes back and the kept call is sent, then twice more. */
    async replayed(): Promise<HomeAnswer> {
      const [kept] = x.host.state.kept;
      await x.host.link();
      const answer = x.host.state.answers.at(-1) as HomeAnswer;
      const again = () => x.host.work().home.call({ hostId: x.host.id, ...kept });
      expect(await again()).toEqual(answer);
      expect(await again()).toEqual(answer);
      return answer;
    },
    notices: (key: string) =>
      x.d.rows('select id from inbox_items where title_key = ?', key).length,
    waiting: () =>
      x.d
        .rows<{ payload: string }>(
          "select payload from events where name = 'worker.deferred_waiting'",
        )
        .map(({ payload }) => JSON.parse(payload) as Record<string, unknown>),
    spoken: () =>
      x.d.rows<{ author_agent_id: string; text: string }>(
        `select author_agent_id, text from messages
            where conversation_id = ? and author_kind = 'agent' order by ord`,
        channel,
      ),
  };
}
type Team = Awaited<ReturnType<typeof desktop>>;
const task = (agentId: string, more: object = {}) => ({
  agent_id: agentId,
  instruction: 'Read the tide table',
  ...more,
});

/** Each of them has a Core of its own, and some wait for days of its clock. */
const SLOW = { timeout: 90_000 };

it(
  'L19 AC 27: a run on a host gives work to a member, and the worker runs there',
  SLOW,
  async () => {
    const d = await desktop();
    const { host, there, ada, bob, eve } = d;
    const caller = d.begin({ mode: 'ask' });
    d.d.write((tx) => {
      d.d.runs.ctx.taint.raise?.(d.d.run(caller).session_id, 'tainted', 'web', tx);
    });
    const answer = await host.call({ runId: caller }, 'delegate', task(bob));
    const row = d.worker();
    expect(answer).toEqual({
      status: 'worker',
      workerRunId: row.run_id,
      sessionId: row.session_id,
      where: 'host',
    });
    expect(row).toMatchObject({
      agent_id: bob,
      parent_run_id: caller,
      root_run_id: caller,
      origin: 'delegate',
      detached: 0,
    });
    expect(d.d.run(row.run_id)).toMatchObject({
      permission_mode: 'ask',
      instruction_source: 'agent',
      initiating_principal: `agent:${ada}`,
    });
    expect(d.d.taint(row.run_id)).toBe('tainted');
    expect(there.onHost(row.run_id)).toBe(true);
    // This computer never starts it.
    await d.pass(HOUR, HOUR / 4);
    expect(await d.t.calls()).toEqual([]);
    expect(host.work().home.workerResult(row.run_id)).toBeUndefined();
    host.finish(row.run_id, 'High at noon.');
    await d.until(() => d.worker().state === 'finished');
    expect(host.work().home.workerResult(row.run_id)).toMatchObject({
      output: { session_id: row.session_id, result: 'High at noon.' },
      untrusted: true,
      failed: false,
    });
    // A stranger is refused as it is here, and nothing is left of the call but its answer.
    expect(await host.call({ runId: caller }, 'delegate', task(eve))).toMatchObject({
      status: 'refused',
    });
    expect(d.d.workers()).toHaveLength(1);
  },
);

it(
  'L19 AC 27: with `on: desktop` the worker runs here, and the host reads its result',
  SLOW,
  async () => {
    const d = await desktop();
    const { host, there, bob } = d;
    await d.t.load([says('Read the tide table', 'High at noon.')]);
    const caller = d.begin();
    const answer = await host.call({ runId: caller }, 'delegate', task(bob, { on: 'desktop' }));
    expect(answer).toMatchObject({ status: 'worker', where: 'desktop' });
    const { run_id: runId } = d.worker();
    expect(there.onHost(runId)).toBe(false);
    await d.until(() => d.worker().state === 'finished');
    expect(host.work().home.workerResult(runId)).toMatchObject({
      output: { result: 'High at noon.' },
      // Its caller is on a host, so what it says is untrusted there (R79).
      ...{ untrusted: true, failed: false },
    });
  },
);

it('L19 AC 27: a host that is full gives the worker back, and it runs here', SLOW, async () => {
  const d = await desktop();
  const { host, bob } = d;
  await d.t.load([says('Read the tide table', 'High at noon.')]);
  host.state.takesRuns = false;
  const answer = await host.call({ runId: d.begin() }, 'delegate', task(bob));
  expect(answer).toMatchObject({ status: 'worker', where: 'desktop' });
  await d.until(() => d.worker().state === 'finished');
});

it(
  'L19 AC 27: without a link an installed target works there, and any other one waits',
  SLOW,
  async () => {
    const d = await desktop();
    const { host, there, t, ada, bob } = d;
    const id = await d.schedule(ada, { prompt: 'Write the digest and ask @Bob to read it' });
    await d.install(id);
    // The template names whom the host may ask by itself.
    expect(host.work().spec(id)).toMatchObject({ delegateAgentIds: [bob] });
    await host.link();
    host.cut();
    const caller = d.begin();
    const ids = host.ids();
    const alone = {
      runId: ids.next('run'),
      sessionId: ids.next('ses'),
      conversationId: ids.next('cnv'),
      agentId: bob,
      status: 'completed',
      automationId: null,
      text: 'I read it.',
      at: t.clock.now(),
      parentRunId: caller,
      rootRunId: caller,
    };
    host.state.workers.push(alone);
    expect(await host.call({ runId: caller }, 'delegate', task(bob))).toEqual({
      status: 'deferred',
    });
    expect(d.d.workers()).toEqual([]);
    expect(await d.replayed()).toMatchObject({ status: 'worker' });
    // The one that ran there is here now, and the kept call started exactly one more.
    expect(d.d.run(alone.runId)).toMatchObject({ agent_id: bob, status: 'completed' });
    expect(d.worker()).toMatchObject({ parent_run_id: caller, agent_id: bob });
    expect(there.onHost(d.worker().run_id)).toBe(true);
  },
);

/** Ada asked while the link was down, and ended before it came back. */
async function late(d: Team, input: object, after: number, how: object = {}) {
  const caller = d.begin();
  d.host.cut();
  await d.host.call({ runId: caller }, 'delegate', input, how);
  await d.together(5 * 60_000);
  d.there.end(caller);
  await d.together(after - 5 * 60_000, HOUR / 2);
  return caller;
}

it('L19 AC 28: two hours later the worker of a caller that ended starts alone', SLOW, async () => {
  const d = await desktop();
  const { host, bob } = d;
  const caller = await late(d, task(bob), 2 * HOUR);
  expect(await d.replayed()).toMatchObject({ status: 'worker', where: 'host' });
  const row = d.worker();
  expect(row).toMatchObject({ detached: 1, root_run_id: caller, parent_run_id: caller });
  expect(d.placed()).toEqual([{ where: 'host', detached: true }]);
  // The end of its caller is no end for it, not after a restart either.
  await d.pass(HOUR, HOUR / 4);
  await d.t.restart();
  await d.pass(5 * 60_000, 60_000);
  expect(d.d.run(row.run_id).status).not.toBe('cancelled');
  host.finish(row.run_id, 'High at noon.');
  await d.until(() => d.worker().state === 'finished');
  const cards = d.d
    .rows<{ blocks: string }>('select blocks from messages where run_id = ?', caller)
    .flatMap(({ blocks }) => JSON.parse(blocks) as { type: string }[])
    .filter(({ type }) => type === 'worker');
  expect(cards).toEqual([expect.objectContaining({ event: 'finished', detached: true })]);
  await d.until(() => d.notices('inbox.detached_worker_finished') === 1);
  await d.pass(5 * 60_000, 60_000);
  expect(d.notices('inbox.detached_worker_finished')).toBe(1);
});

it(
  'L19 AC 28: three days later it waits, and "Run it now" starts the agent that was named',
  SLOW,
  async () => {
    const d = await desktop();
    const { host, bob } = d;
    const caller = await late(d, task(bob), 3 * DAY);
    expect(await d.replayed()).toEqual({ status: 'needs_user' });
    expect(d.d.workers()).toEqual([]);
    expect(d.waiting()).toMatchObject([{ hostId: host.id, rootRunId: caller, agentId: bob }]);
    const { call_id: callId = '' } = d.there.stored()[0] ?? {};
    const now = () => host.work().home.resolve(host.id, callId, 'apply', 'local-desktop');
    expect(await now()).toMatchObject({ status: 'worker' });
    await expect(now()).rejects.toMatchObject({ code: 'host.deferred_not_found' });
    const row = d.worker();
    // AC 31: it pays for itself.
    expect(row).toMatchObject({ agent_id: bob, detached: 1, root_run_id: row.run_id });
    expect(d.d.run(row.run_id)).toMatchObject({ initiating_principal: 'local-desktop' });
  },
);

it('L19 AC 28: a worker without a name runs as the agent of its caller', SLOW, async () => {
  const d = await desktop();
  const { host, ada } = d;
  await late(d, { instruction: 'Read the tide table', label: 'Tides' }, 3 * DAY);
  await d.replayed();
  const { call_id: callId = '' } = d.there.stored()[0] ?? {};
  await host.work().home.resolve(host.id, callId, 'apply', 'local-desktop');
  expect(d.worker()).toMatchObject({ agent_id: null, name: 'Tides' });
  expect(d.d.run(d.worker().run_id).agent_id).toBe(ada);
});

it(
  'L19 AC 29: work that a tainted host run asked for starts tainted, in the mode of then',
  SLOW,
  async () => {
    const d = await desktop();
    const { host, bob } = d;
    const caller = d.begin({ mode: 'auto-edit' });
    host.cut();
    await host.call({ runId: caller }, 'delegate', task(bob), {
      taint: 'tainted',
      sources: ['web'],
      mode: 'ask',
    });
    await d.replayed();
    const { run_id: runId } = d.worker();
    expect(d.d.taint(runId)).toBe('tainted');
    expect(d.d.taint(caller)).toBe('tainted');
    expect(d.d.run(runId).permission_mode).toBe('ask');
  },
);

/** The lead answers in the channel, asks for more while the link is down, and ends. */
async function lead(
  d: Team,
  tool: 'channel_assign' | 'channel_reply' | 'channel_transfer',
  input: object,
) {
  await d.t.load([{ ...says('Plan the trip', 'Planned.'), delayMs: 10_000 }]);
  const { runId } = await d.d.send(d.channel, 'Plan the trip');
  await d.until(() => d.d.run(runId).status === 'running');
  d.host.cut();
  expect(await d.host.call({ runId }, tool, input)).toEqual({ status: 'deferred' });
  await d.until(() => d.d.run(runId).status === 'completed');
  await d.d.settled();
  return runId;
}

it(
  'L19 AC 31: an assignment that the lead made before it ended starts one worker',
  SLOW,
  async () => {
    const d = await desktop();
    const { bob, host } = d;
    const root = await lead(d, 'channel_assign', {
      agentId: bob,
      instruction: 'Read the tide table',
    });
    expect(await d.replayed()).toMatchObject({ status: 'done' });
    const assigned = d.d.workers().filter(({ origin }) => origin === 'channel_assign');
    expect(assigned).toMatchObject([{ agent_id: bob, parent_run_id: root, root_run_id: root }]);
    host.finish(assigned[0]?.run_id ?? '', 'High at noon.');
    await d.until(() => d.spoken().some(({ text }) => text.includes('High at noon.')));
  },
);

it('L19 AC 31: a reply that the lead made before it ended is posted once', SLOW, async () => {
  const d = await desktop();
  await lead(d, 'channel_reply', { markdown: 'Bring a coat.' });
  await d.replayed();
  expect(d.spoken().filter(({ text }) => text === 'Bring a coat.')).toEqual([
    { author_agent_id: d.ada, text: 'Bring a coat.' },
  ]);
});

it(
  'L19 AC 31: a transfer that the lead made before it ended makes the target answer',
  SLOW,
  async () => {
    const d = await desktop();
    await lead(d, 'channel_transfer', { agentId: d.bob, note: 'Bob knows the tides' });
    await d.t.load([says('trigger payload', 'We leave at nine.')]);
    await d.replayed();
    await d.until(() => d.spoken().some(({ text }) => text === 'We leave at nine.'));
    expect(d.spoken().at(-1)).toEqual({ author_agent_id: d.bob, text: 'We leave at nine.' });
  },
);

it(
  'L19 AC 31: a caller that went on without its worker does not stop it a minute later',
  SLOW,
  async () => {
    const d = await desktop();
    const { host, there, bob } = d;
    const other = await d.d.channel([d.ada, bob]);
    const [goes, waits] = [d.begin(), d.begin({ conversationId: other })];
    host.cut();
    await host.call({ runId: goes }, 'delegate', task(bob));
    await host.call({ runId: waits }, 'delegate', task(bob), { waits: true });
    await host.link();
    const states = () =>
      d.d.workers().map((row) => ({
        parent: row.parent_run_id,
        detached: (row as { detached?: number }).detached,
      }));
    expect(states()).toEqual([
      { parent: goes, detached: 1 },
      { parent: waits, detached: 0 },
    ]);
    await d.pass(60_000, 60_000);
    there.end(goes);
    there.end(waits);
    await d.until(() => d.d.workers()[1]?.state === 'cancelled');
    await d.pass(5 * 60_000, 60_000);
    expect(d.d.workers()[0]?.state).not.toBe('cancelled');
  },
);

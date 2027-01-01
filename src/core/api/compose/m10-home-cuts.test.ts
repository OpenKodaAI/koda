import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { calls, homeOf, teamOf, workersOf, type Pair } from './m10-home-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';

/**
 * The link breaks at the worst moment of each kind of write: before the desktop hears of it, after
 * it was done and before its answer, and before the answer of the replay (L24b §5.19).
 */

const TIME = { timeout: 60_000 };
const MINUTE = 60_000;
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const NOTE = { title: 'Colour', content: 'The door is green.', kind: 'fact' };
const SKILL = {
  ...{ name: 'paint-door', title: 'Paint', description: 'How to paint a door' },
  instructions: 'Take a brush.',
};
const ROUTINE = {
  ...{ name: 'Morning', instruction: 'Look at the door.' },
  trigger: { kind: 'schedule', cron: '0 9 * * *', tz: 'UTC' },
};

interface Kind {
  /** The call of the model, and what there is one of afterwards. */
  ask(h: Pair, about: { task: string; agent: string }): [string, object];
  count: string;
}
const KINDS: Record<string, Kind> = {
  remember: { ask: () => ['remember', NOTE], count: 'memories' },
  create_skill: { ask: () => ['create_skill', SKILL], count: 'skills' },
  task_create: {
    ask: () => ['task_create', { title: 'Second' }],
    count: "tasks where title = 'Second'",
  },
  task_comment: {
    ask: (_h, { task }) => ['task_comment', { task_id: task, text: 'Once' }],
    count: "task_events where text = 'Once'",
  },
  routine_create: {
    ask: () => ['routine_create', ROUTINE],
    count: "host_home_calls where service = 'routine_create'",
  },
  delegate: {
    ask: (_h, { agent }) => [
      'delegate',
      { agent_id: agent, instruction: 'Look at the door.', wait: false },
    ],
    count: 'workers',
  },
};
const NAMES = Object.keys(KINDS);

/** Cuts the link in the first transaction of a Core after which `now` is true. */
function cutWhen(h: Pair, side: 'here' | 'there', now: () => boolean) {
  const { db } = side === 'here' ? h.t.core : h.p.host.core;
  const write = db.write.bind(db);
  let done = false;
  db.write = ((fn: never) => {
    const value: unknown = write(fn);
    if (!done && now()) {
      done = true;
      db.write = write;
      h.p.server.link.cut({ refuse: true });
    }
    return value;
  }) as typeof db.write;
  return () => done;
}

async function ready(name: string, delayMs: number) {
  const h = await pair({ writes: true });
  const home = homeOf(h);
  const { target, team } = await teamOf(h, true);
  const task = (await h.t.client.tasks.create({ title: 'Paint' })).value.id;
  const kind = KINDS[name]!;
  await h.load([
    { ...calls(kind.ask(h, { task, agent: target })), delayMs },
    said('Went on'),
    said('And the worker'),
    said('More'),
  ]);
  const { runId, conversationId: at } = await home.starts('Work', team);
  const answered = () => home.kept().some(({ service }) => service === name);
  const count = () => home.one<{ n: number }>(`select count(*) as n from ${kind.count}`).n;
  const quiet = () => home.waiting().filter(({ state }) => state === 'pending');
  return { h, home, runId, at, answered, count, quiet };
}

describe.skipIf(process.platform === 'win32')('a link that breaks at a write', TIME, () => {
  it.each(NAMES)(
    'L24b AC 32, L06 AC 62, L18 AC 43, L17 AC 48, L19 AC 27: %s waits, and its replay without an answer does it once',
    async (name) => {
      const { h, home, runId, at, answered, count, quiet } = await ready(name, MINUTE);
      await h.away();
      h.p.host.clock.advance(MINUTE);
      await h.until(quiet).toHaveLength(1);
      await h.until(() => home.hostStatus(runId)).toBe('completed');
      expect(answered()).toBe(false);
      const [result] = home.results(runId);
      expect(JSON.parse(result!.text)).toMatchObject({ status: 'deferred' });

      const cut = cutWhen(h, 'here', answered);
      h.p.server.link.restore();
      await h.until(cut).toBe(true);
      await h.until(() => h.p.cores().current(h.p.id)).toBeUndefined();
      expect(count()).toBe(1);
      expect(quiet()).toHaveLength(1);
      const [first] = home.kept();
      await h.back();
      await h.until(quiet).toEqual([]);
      expect(count()).toBe(1);
      // An answer that the host has may go, unless a person still has to say something.
      for (const row of home.kept()) expect(row.call_id).toBe(first?.call_id);
      // The host wrote down what became of it, once. The copy has that line from there.
      const told = () =>
        h.logs(at).here.filter(({ type }) => type === 'home.deferred_result').length;
      await h.until(told).toBe(1);
      const places = (side: 'here' | 'there') =>
        h.logs(at)[side].map(({ seq, type }) => `${seq} ${type}`);
      await h.until(() => places('here').length - places('there').length).toBe(0);
      expect(places('here')).toEqual(places('there'));
      expect(told()).toBe(1);
      expect(home.approvals().length).toBeLessThanOrEqual(1);
    },
  );

  it.each(NAMES)(
    'L24b AC 87, L08 AC 38, L19 AC 27: %s done over a link that broke before its answer is done once',
    async (name) => {
      const { h, home, runId, answered, count, quiet } = await ready(name, 500);
      const cut = cutWhen(h, 'here', answered);
      await h.until(cut).toBe(true);
      await h.until(() => home.hostStatus(runId)).toBe('completed');
      expect(count()).toBe(1);
      await h.back();
      await h.until(quiet).toEqual([]);
      await h.until(() => h.run(runId)?.status).toBe('completed');
      expect(count()).toBe(1);
      expect(home.approvals().length).toBeLessThanOrEqual(1);
      expect(home.results(runId)).toHaveLength(1);
      expect(workersOf(h).here()).toHaveLength(name === 'delegate' ? 1 : 0);
    },
  );
});

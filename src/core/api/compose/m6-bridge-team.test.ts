import { expect, it, vi } from 'vitest';
import { call, config, liveFixture } from '../../../../test/fixtures/m6-bridge';
import { turn as modelTurn } from './m4-fixture';

/** An agent on a CLI works with the team over the bridge, as an agent of Koda's own runtime does. */
async function codex() {
  const f = await liveFixture('codex', { execute: true });
  const h = await f.rt.start(f.start);
  const args = config(f.peers[0].out);
  await f.rt.send(h, f.turn);
  return { ...f, args };
}
const names = (f: Awaited<ReturnType<typeof codex>>) =>
  f.t.db.prepare('select name from agents order by rowid').pluck().all();
const lia = {
  name: 'Lia',
  role: 'Writer',
  instructions: 'You write short launch texts. Ask when the audience is not clear.',
};

it('R5850 an agent on a CLI creates another agent after one yes of the person', async () => {
  const f = await codex();
  const before = names(f);
  const action = f.invoke(f.args, call('agent_create', { agents: [lia] }));
  const approval = await f.answer();
  expect(approval).toMatchObject({ toolName: 'agent_create', kind: 'instructions.write' });
  const { data } = await action;
  expect(data).toContain('Lia');
  expect(data).not.toContain('"isError":true');
  expect(names(f)).toEqual([...before, 'Lia']);
  expect(await f.pending()).toBeUndefined();
});

it('R5850 an agent on a CLI hands work to a worker and reads its answer', async () => {
  const f = await codex();
  await f.t.load([modelTurn([{ text: 'A new ferry, every day at noon.' }])]);
  const instruction = 'Write one line about the ferry.';
  const work = f.invoke(f.args, call('delegate', { instruction }));
  let answer: string | undefined;
  void work.then(({ data }) => (answer = data));
  await vi.waitFor(
    () => {
      f.t.clock.advance(0);
      expect(answer).toContain('A new ferry, every day at noon.');
    },
    { timeout: 20_000 },
  );
});

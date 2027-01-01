import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { channelHarness, type ChannelHarness } from './testing';
import { insertWorker } from './start';

/** The budgets of L19 §8 and the pages of `workers.list` over 1,000 workers. */

let h: ChannelHarness;
beforeEach(() => void (h = channelHarness(migratedTestDb())));
afterEach(() => h.close());

/** The middle of several tries, so that one pause of the machine does not count. */
function median(tries: number, work: () => void): number {
  const times = Array.from({ length: tries }, () => {
    const from = performance.now();
    work();
    return performance.now() - from;
  });
  return times.sort((a, b) => a - b)[Math.floor(tries / 2)] ?? Infinity;
}

it('pages 1,000 workers newest first, each within 20 ms', async () => {
  const [ada, bob] = [h.addAgent('Ada').agentId, h.addAgent('Bob').agentId];
  const team = h.team(ada, bob);
  const { runId } = h.send(team, 'Go');
  h.say(runId, 'On it');
  await h.call('channel_assign', runId, { agentId: bob, instruction: 'Do it' });
  const [first] = h.workers();
  if (!first) throw new Error('no worker');
  h.db.write((tx) => {
    const columns = (tx.conn.pragma('table_info(runs)') as { name: string }[])
      .map((c) => c.name)
      .filter((name) => name !== 'id' && name !== 'start_key');
    const copy = tx.conn.prepare(
      `insert into runs (id, ${columns.join(', ')}) select ?, ${columns.join(', ')} from runs where id = ?`,
    );
    for (let i = 1; i < 1_000; i += 1) {
      const id = h.ctx.ids.next('run');
      copy.run(id, first.run_id);
      insertWorker(tx, { ...first, run_id: id, worker_id: id });
    }
  });
  const list = (cursor?: string) =>
    h.core.channels.workers.list({ conversationId: team, ...(cursor ? { cursor } : {}) });
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = list(cursor);
    seen.push(...page.items.map((w) => w.workerId));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  expect(seen).toEqual(
    h
      .workers()
      .map((w) => w.worker_id)
      .reverse(),
  );
  expect(median(9, () => list())).toBeLessThan(20);
  expect(() => list('nonsense')).toThrow(expect.objectContaining({ code: 'rpc.invalid_input' }));
});

it('routes a message among twelve members within 5 ms', () => {
  const ids = Array.from({ length: 12 }, (_, i) => h.addAgent(`Agent ${String(i)}`).agentId);
  const team = h.team(...ids);
  const channels = h.ctx.channels();
  if (!channels) throw new Error('no channels');
  const input = {
    conversationId: team,
    text: `${'word '.repeat(2_000)} @everyone @Agent 11 and the rest`,
    uploadIds: [],
    delivery: 'queue' as const,
  };
  const time = median(9, () =>
    h.db.write((tx) => expect(channels.route(tx, team, input).agents).toHaveLength(12)),
  );
  expect(time).toBeLessThan(5);
});

it('updates the card of a worker within 100 ms of its change', async () => {
  const [ada, bob] = [h.addAgent('Ada').agentId, h.addAgent('Bob').agentId];
  const team = h.team(ada, bob);
  const { runId } = h.send(team, 'Go');
  const card = h.say(runId, 'On it');
  await h.call('channel_assign', runId, { agentId: bob, instruction: 'Do it' });
  h.pass();
  const [worker] = h.workers();
  if (!worker) throw new Error('no worker');
  const from = performance.now();
  h.end(worker.run_id, 'Ready');
  expect(performance.now() - from).toBeLessThan(100);
  expect(h.messages(team).find((m) => m.id === card)?.blocks).toContainEqual(
    expect.objectContaining({ type: 'worker', event: 'finished' }),
  );
});

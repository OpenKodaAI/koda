import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { calls, homeOf, type Pair } from './m10-home-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';

/** Writes that wait for the desktop, and what the desktop does with them (L24b §5.19). */

const TIME = { timeout: 60_000 };
const HOUR = 3_600_000;
const MINUTE = 60_000;
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const later = (turn: object, delayMs = MINUTE) => ({ ...turn, delayMs });
const comment = (task_id: string, text: string) =>
  ['task_comment', { task_id, text }] as [string, object];

/** The host works on something, its link goes away, and only then its model answers. */
async function alone(h: Pair, turns: object[], text = 'Work') {
  const home = homeOf(h);
  await h.load([later(turns[0]!), ...turns.slice(1)]);
  const at = await home.starts(text);
  await h.away();
  h.p.host.clock.advance(MINUTE);
  return { ...at, home };
}
const newTask = async (h: Pair, title = 'Paint the door') =>
  (await h.t.client.tasks.create({ title })).value.id;
const commentsOf = (h: Pair) =>
  homeOf(h)
    .all<{ text: string }>(
      "select text from task_events where text is not null and code like '%comment%' order by rowid",
    )
    .map(({ text }) => text);

describe.skipIf(process.platform === 'win32')('the backlog of a host', TIME, () => {
  it('L24b AC 70: 120 calls come in three pages, and a lost answer 48 h ago repeats nothing', async () => {
    const h = await pair({ writes: true });
    const task = await newTask(h);
    const said120 = Array.from({ length: 120 }, (_, n) => `Coat ${n}`);
    const { home, runId } = await alone(h, [
      ...Array.from({ length: 15 }, (_, n) =>
        calls(...said120.slice(n * 8, n * 8 + 8).map((text) => comment(task, text))),
      ),
      said('Done'),
    ]);
    await h.until(() => home.hostStatus(runId)).not.toBe('running');
    await h.until(() => home.hostStatus(runId)).toBe('completed');
    expect(home.waiting()).toHaveLength(120);

    // The second page is through at the host, and its answer never arrives.
    const { db } = h.p.host.core;
    const write = db.write.bind(db);
    db.write = ((fn: never) => {
      const value: unknown = write(fn);
      if (home.waiting().filter(({ state }) => state === 'pending').length === 20) {
        db.write = write;
        h.p.server.link.cut({ refuse: true });
      }
      return value;
    }) as typeof db.write;
    h.p.server.link.restore();
    await h.until(() => home.waiting().filter(({ state }) => state === 'pending').length).toBe(20);
    await h.until(() => h.p.cores().current(h.p.id)).toBeUndefined();
    const acked = home.one<{ deferred_acked_seq: number }>('select * from host_sync');
    expect(acked.deferred_acked_seq).toBe(50);
    // The answers of the first page may go. Those of the second are kept until it is heard.
    expect(home.kept()).toHaveLength(50);

    h.t.clock.advance(48 * HOUR);
    h.p.host.clock.advance(48 * HOUR);
    await h.back();
    await h.until(() => commentsOf(h).length).toBe(120);
    expect(commentsOf(h)).toEqual(said120);
    await h.until(() => home.kept()).toEqual([]);
    // The last one stays, so that its number is never used again.
    await h.until(() => home.waiting().filter(({ state }) => state === 'pending')).toEqual([]);
    expect(home.one<{ deferred_acked_seq: number }>('select * from host_sync')).toMatchObject({
      deferred_acked_seq: 120,
    });
  });

  it('L24b AC 71: a change of a deleted task waits for the person, who discards it or applies it', async () => {
    const h = await pair({ writes: true });
    const gone = await newTask(h, 'Gone');
    const locked = await newTask(h, 'Locked');
    const { home, runId } = await alone(h, [
      calls(
        ['task_update', { task_id: gone, title: 'Renamed' }],
        ['task_update', { task_id: locked, title: 'Renamed as well' }],
        ['remember', { title: 'Colour', content: 'Green.', kind: 'fact' }],
      ),
      said('Done'),
    ]);
    await h.until(() => home.hostStatus(runId)).toBe('completed');
    const row = home.one<Record<string, unknown>>('select * from tasks where id = ?', locked);
    h.t.db.prepare('delete from tasks').run();
    await h.back();
    await h.until(() => home.waiting().filter(({ state }) => state === 'pending')).toEqual([]);
    const outcomes = () => home.kept().map(({ outcome }) => outcome);
    await h.until(outcomes).toEqual(['needs_user', 'needs_user', 'pending_approval']);
    const raised = () =>
      home.all<{ payload: string }>(
        "select payload from events where name = 'host.deferred_needs_user'",
      );
    expect(raised()).toHaveLength(2);
    const [first, second] = home.kept();
    const hostId = h.p.id as `hst_${string}`;
    await h.t.client.hosts.resolveDeferred({ hostId, callId: first!.call_id, action: 'discard' });
    expect(outcomes()).toEqual(['discarded', 'needs_user', 'pending_approval']);

    // Two more pages say that the host has every answer.
    for (const _ of [1, 2]) {
      await h.away();
      await h.back();
    }
    await h.until(outcomes).toEqual(['needs_user', 'pending_approval']);
    // It can be done now, and is done as the person asked it at the time.
    const names = Object.keys(row);
    h.t.db
      .prepare(`insert into tasks (${names.join()}) values (${names.map(() => '?').join()})`)
      .run(...Object.values(row));
    await h.t.client.hosts.resolveDeferred({ hostId, callId: second!.call_id, action: 'apply' });
    expect(outcomes()).toEqual(['applied', 'pending_approval']);
    expect(await h.t.client.tasks.get({ id: locked })).toMatchObject({ title: 'Renamed as well' });
    // A yes to the memory ends the last one.
    const [asked] = home.approvals().filter(({ state }) => state === 'pending');
    await h.t.client.approvals.answer({ approvalId: asked!.id as `apr_${string}`, answer: 'deny' });
    await h.until(outcomes).toEqual(['applied', 'denied']);
    await expect(
      h.t.client.hosts.resolveDeferred({ hostId, callId: first!.call_id, action: 'apply' }),
    ).rejects.toMatchObject({ code: 'host.deferred_not_found' });
  });

  it('L24b AC 71: past 500 calls a write is refused for now, and its run waits for the link', async () => {
    const h = await pair({ writes: true });
    const home = homeOf(h);
    await h.load([
      later(calls(['remember', { title: 'A', content: 'B', kind: 'fact' }])),
      said('On'),
    ]);
    const { runId } = await home.starts();
    await h.away();
    const add = h.host.prepare(
      `insert into deferred_home_calls (call_id, seq, root_run_id, run_id, service, input_json,
         recorded_at, taint_state, instruction_source, unattended, chain_depth, mode)
       values (?, ?, ?, ?, 'task_comment', ?, 0, 'clean', 'owner', 0, 0, 'ask')`,
    );
    const task = await newTask(h);
    for (let n = 1; n <= 500; n += 1)
      add.run(
        ...[`stp_filler_${String(n).padStart(8, '0')}`, n, runId, runId],
        JSON.stringify({ task_id: task, text: `Old ${n}` }),
      );
    h.p.host.clock.advance(MINUTE);
    await h.until(() => home.hostStatus(runId)).toBe('held');
    const [result] = home.results(runId);
    expect(result).toMatchObject({ tool: 'remember', status: 'done' });
    expect(JSON.parse(result!.text)).toEqual({ status: 'deferred_full' });
    expect(home.waiting()).toHaveLength(500);
    expect(home.onHost('select hold_reason from runs')).toEqual([{ hold_reason: 'home' }]);
    await h.back();
    await h.until(() => home.hostStatus(runId)).toBe('completed');
    await h.until(() => h.run(runId)?.status).toBe('completed');
  });

  it('L24b AC 106: a write without an answer waits under its name although the link is up', async () => {
    const h = await pair({ writes: true });
    const home = homeOf(h);
    const task = await newTask(h);
    await h.load([calls(comment(task, 'Once'), comment(task, 'After it')), said('Done')]);
    // The desktop does what it was asked, and its answer never arrives.
    const { db } = h.t.core;
    const write = db.write.bind(db);
    db.write = ((fn: never) => {
      const value: unknown = write(fn);
      if (commentsOf(h).length === 1) {
        db.write = write;
        h.p.host.clock.advance(31_000);
      }
      return value;
    }) as typeof db.write;
    const { runId } = await home.starts();
    await h.until(() => home.hostStatus(runId)).toBe('completed');
    expect(home.results(runId).map(({ status }) => status)).toEqual(['done', 'done']);
    await h.away();
    await h.back();
    await h.until(() => commentsOf(h)).toEqual(['Once', 'After it']);
    await h.until(() => home.waiting().filter(({ state }) => state === 'pending')).toEqual([]);
  });
});

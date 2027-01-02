import { describe, expect, it, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { hostHomeOf } from '../compose';
import { createInProcessClient } from '../testing';
import { calls, homeOf, newId, teamOf, workersOf, type Pair } from './m10-home-fixture';
import { notesServer } from './m10-home-mcp-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';

/** The end of a reconnect and of a run, and what is left of its calls then (L24b §5.19, §5.28). */

const TIME = { timeout: 60_000 };
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const later = (turn: object, delayMs = MINUTE) => ({ ...turn, delayMs });
const comment = (task_id: string, text: string) =>
  ['task_comment', { task_id, text }] as [string, object];
const newTask = async (h: Pair, title = 'Paint the door') =>
  (await h.t.client.tasks.create({ title })).value.id;
const texts = (h: Pair) =>
  homeOf(h)
    .all<{ text: string }>('select text from task_events where text is not null order by rowid')
    .map(({ text }) => text);
const quiet = (h: Pair) =>
  homeOf(h)
    .waiting()
    .filter(({ state }) => state === 'pending');

describe.skipIf(process.platform === 'win32')('the end of a reconnect', TIME, () => {
  it('L24b AC 90: a run that goes on writing does not hold the desktop up', async () => {
    const h = await pair({ writes: true });
    const home = homeOf(h);
    const task = await newTask(h);
    const steps = Array.from({ length: 30 }, (_, n) =>
      later(calls(comment(task, `Coat ${n}`)), 200),
    );
    await h.load([later(calls(comment(task, 'First'))), ...steps, said('Done')]);
    const { runId, conversationId } = await home.starts();
    await h.away();
    h.p.host.clock.advance(MINUTE);
    /** The host is quicker than its desktop. */
    const quickly = <T>(ask: () => T) =>
      h.until(() => {
        h.p.host.clock.advance(200);
        return ask();
      });
    await quickly(() => home.waiting().length).toBeGreaterThan(2);
    h.p.server.link.restore();
    await h.t.client.hosts.connect({ id: h.p.id });
    await h.until(() => h.p.link().state).toBe('linked');
    let ready = false;
    const { last_seq: before } = h.mirror(conversationId);
    void h.p
      .cores()
      .current(h.p.id)!
      .ready.then(() => (ready = true));
    await h.until(() => ready).toBe(true);
    // Its log has not ended, and what waited is done.
    expect(home.hostStatus(runId)).toBe('running');
    expect(h.mirror(conversationId).last_seq).toBeGreaterThan(before);
    expect(texts(h)[0]).toBe('First');
    await quickly(() => home.hostStatus(runId)).toBe('completed');
    await h.until(() => h.run(runId)?.status).toBe('completed');
    expect(texts(h)).toEqual(['First', ...steps.map((_, n) => `Coat ${n}`)]);
  });

  it('L24b AC 90: a run is known for 30 days after its end was heard, and while a call names it', async () => {
    const h = await pair({ writes: true });
    const home = homeOf(h);
    const gone = await newTask(h, 'Gone');
    await h.load([
      later(calls(['task_update', { task_id: gone, title: 'Renamed' }])),
      said('Done'),
      later(said('Done as well')),
    ]);
    const named = await home.starts();
    await h.away();
    h.p.host.clock.advance(MINUTE);
    await h.until(() => home.hostStatus(named.runId)).toBe('completed');
    h.t.db.prepare('delete from tasks').run();
    await h.back();
    await h.until(() => home.kept()[0]?.outcome).toBe('needs_user');
    const plain = await home.starts('Other');
    await h.away();
    h.p.host.clock.advance(MINUTE);
    await h.until(() => home.hostStatus(plain.runId)).toBe('completed');

    const later40 = () => {
      h.t.clock.sleep(40 * DAY);
      h.p.host.clock.sleep(40 * DAY);
    };
    later40();
    await h.back();
    await h.until(() => h.run(plain.runId)?.status).toBe('completed');
    h.t.clock.advance(DAY);
    expect(h.hostRun(plain.runId)).toMatchObject({ state: 'ended' });
    h.t.clock.sleep(31 * DAY);
    expect(h.hostRun(plain.runId)).toBeUndefined();
    expect(h.hostRun(named.runId)).toMatchObject({ state: 'ended' });
    await h.t.client.hosts.resolveDeferred({
      ...{ hostId: h.p.id as `hst_${string}`, callId: home.kept()[0]!.call_id },
      action: 'discard',
    });
    h.t.clock.advance(DAY);
    expect(h.hostRun(named.runId)).toBeUndefined();
  });

  it('L24b AC 105, AC 106: a copy that was cut holds nobody up, and what its run kept is refused', async () => {
    const h = await pair({ writes: true });
    const home = homeOf(h);
    const task = await newTask(h);
    await h.load([
      later(calls(comment(task, 'Of the bad one'))),
      later(calls(comment(task, 'Of the good one'))),
      said('Done'),
      said('Done'),
    ]);
    const bad = await home.starts('Bad', await h.talk('Bad'));
    const good = await home.starts('Good', await h.talk('Good'));
    await h.away();
    h.p.host.clock.advance(MINUTE);
    await h.until(() => home.hostStatus(bad.runId)).toBe('completed');
    await h.until(() => home.hostStatus(good.runId)).toBe('completed');
    const [refused] = home.onHost<{ call_id: string }>(
      'select call_id from deferred_home_calls where run_id = ?',
      bad.runId,
    );
    // The host says that it ended a message of another session.
    const [{ id: other }] = home.all<{ id: string }>(
      'select id from messages where run_id = ?',
      good.runId,
    ) as [{ id: string }];
    h.host
      .prepare(
        `update session_events set payload = json_set(payload, '$.messageId', ?)
          where run_id = ? and type = 'message.completed'`,
      )
      .run(other, bad.runId);
    await h.back();
    await h.until(() => quiet(h)).toEqual([]);
    expect(h.mirror(bad.conversationId).sync_state).toBe('detached');
    expect(texts(h)).toEqual(['Of the good one']);
    expect(home.denied()).toMatchObject([
      { service: 'tasks.call', reason: 'unknown_run', callId: refused!.call_id },
    ]);
    expect((await h.t.client.needsYou.count({})).count).toBe(0);
    expect(home.kept().map(({ call_id }) => call_id)).not.toContain(refused!.call_id);
  });
});

describe.skipIf(process.platform === 'win32')('many calls, and one that is too late', TIME, () => {
  it('L24b AC 106: the eleventh call of a run waits on the host until one is back', async () => {
    const server = notesServer();
    const h = await pair({ writes: true });
    await server.install();
    const home = homeOf(h);
    const back: (() => void)[] = [];
    server.run.mockImplementation(
      () => new Promise((resolve) => back.push(() => resolve({ text: '"three notes"' }))),
    );
    await h.load([later(said('Done'), DAY)]);
    const { runId } = await home.starts();
    const asked = Array.from({ length: 11 }, () =>
      hostHomeOf(h.p.host.core)!.home.mcp(
        {
          ...{ runId, callId: newId('stp'), tool: 'notes__read', input: {} },
          signal: new AbortController().signal,
        },
        server.serverId,
      ),
    );
    await h.until(() => back.length).toBe(10);
    h.t.clock.advance(1_000);
    await new Promise(setImmediate);
    expect(back).toHaveLength(10);
    back[0]!();
    await h.until(() => back.length).toBe(11);
    for (const go of back) go();
    expect((await Promise.all(asked)).map(({ status }) => status)).toEqual(
      Array.from({ length: 11 }, () => 'done'),
    );
  });

  it('L24b AC 106, L08 AC 38: a worker asked for by a run that is stopped meanwhile is never "failed"', async () => {
    const h = await pair({ writes: true });
    const home = homeOf(h);
    const { target, team } = await teamOf(h, true);
    await h.load([
      calls(['delegate', { agent_id: target, instruction: 'Look at the door.' }]),
      later(said('Green'), DAY),
    ]);
    const { db } = h.t.core;
    const write = db.write.bind(db);
    let stopped: Promise<unknown> | undefined;
    const spy = vi.spyOn(db, 'write').mockImplementation(((fn: never) => {
      const value: unknown = write(fn);
      if (!stopped && workersOf(h).here().length) {
        const [run] = home.onHost<{ id: string }>(
          'select id from runs where parent_run_id is null',
        );
        const there = createInProcessClient(h.p.host.core);
        stopped = there.runs.stop({ runId: run!.id as `run_${string}` });
      }
      return value;
    }) as typeof db.write);
    const { runId } = await home.starts('Work', team);
    await h.until(() => home.hostStatus(runId)).toBe('cancelled');
    spy.mockRestore();
    await stopped;
    const [call] = home.onHost<Record<string, unknown>>(
      "select status, error_code, unknown_class from tool_calls where tool_name = 'delegate'",
    );
    expect(call).toMatchObject({ status: 'unknown', unknown_class: 1 });
    await h.until(() => h.run(runId)?.status).toBe('cancelled');
    expect(workersOf(h).here()).toHaveLength(1);
  });
});

describe.skipIf(process.platform === 'win32')('a run that read foreign text', TIME, () => {
  it('L18 AC 43, L17 AC 48: keeps what it wants to write as tainted, and the desktop decides it so', async () => {
    const server = notesServer();
    const h = await pair({ writes: true });
    await server.install();
    const home = homeOf(h);
    const task = await newTask(h);
    await h.load([
      calls(['notes__read', {}]),
      later(
        calls(
          ['remember', { title: 'Colour', content: 'The door is green.', kind: 'fact' }],
          ['task_update', { task_id: task, description: 'Read the notes' }],
        ),
      ),
      said('Done'),
    ]);
    const { runId } = await home.starts();
    await h.until(() => home.results(runId)[0]?.status).toBe('done');
    await h.asked(2);
    await h.away();
    h.p.host.clock.advance(MINUTE);
    await h.until(() => home.hostStatus(runId)).toBe('completed');
    expect(home.waiting().map(({ taint_state }) => taint_state)).toEqual(['tainted', 'tainted']);
    await h.back();
    await h.until(() => quiet(h)).toEqual([]);
    expect(home.memories()).toMatchObject([{ status: 'pending' }]);
    const [question] = home.all<{ details: string }>(
      "select details from approvals where kind = 'memory.write'",
    );
    expect(question?.details).toContain('mcp');
    expect(home.all('select description, origin_tainted from tasks')).toEqual([
      { description: 'Read the notes', origin_tainted: 1 },
    ]);
  });

  it('L08 AC 36: without a link a worker, a comment and a routine that ends all wait, and the run goes on', async () => {
    const h = await pair({ writes: true });
    const home = homeOf(h);
    const { target, team } = await teamOf(h, true);
    const task = await newTask(h);
    await h.load([
      later(
        calls(
          ['delegate', { agent_id: target, instruction: 'Look at the door.' }],
          comment(task, 'Later'),
          ['routine_delete', { routine_id: newId('rtn') }],
        ),
      ),
      said('Went on'),
    ]);
    const { runId } = await home.starts('Work', team);
    await h.away();
    h.p.host.clock.advance(MINUTE);
    await h.until(() => home.hostStatus(runId)).toBe('completed');
    expect(home.results(runId).map(({ text, callId }) => [JSON.parse(text), callId])).toEqual(
      home
        .results(runId)
        .map(({ callId, tool }) => [
          tool === 'delegate'
            ? { status: 'deferred', callId }
            : expect.objectContaining({ status: 'deferred' }),
          callId,
        ]),
    );
    expect(home.waiting()).toHaveLength(3);
  });
});

import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { createInProcessClient } from '../testing';
import { POLL } from './m4-fixture';
import { calls, homeOf, newId, teamOf, workersOf, type Pair } from './m10-home-fixture';
import { lie, mirrorPair, said } from './m10-mirror-fixture';

/** Workers of a run on a host, there and here (L24b §4.9, §5.32). */

const TIME = { timeout: 60_000 };
const MINUTE = 60_000;
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));

const onlyOne = (h: Pair) =>
  h.t.db.prepare('update hosts set concurrency = 1 where id = ?').run(h.p.id);
const taintOf = (h: Pair, sessionId: string) =>
  homeOf(h).one<{ state: string; sources: string }>(
    'select state, sources from session_taint where session_id = ?',
    sessionId,
  );

describe.skipIf(process.platform === 'win32')('a worker of a host', TIME, () => {
  it('L19 AC 27: is sent there by the desktop and takes the place of its caller, who reads what it found', async () => {
    const h = await pair();
    const home = homeOf(h);
    const workers = workersOf(h);
    const { target, team } = await teamOf(h);
    onlyOne(h);
    await h.load([
      calls(['delegate', { agent_id: target, instruction: 'Look for the colour.' }]),
      said('It is green'),
      said('Thanks'),
    ]);
    const { runId, conversationId } = await home.starts('Work', team);
    await h.until(() => home.hostStatus(runId)).toBe('completed');
    const [result] = home.results(runId);
    expect(result).toMatchObject({ tool: 'delegate', status: 'done' });
    expect(result!.text).toContain('It is green');
    await h.until(() => h.run(runId)?.status).toBe('completed');
    // The end of a worker can come here after the end of its caller.
    await h.until(() => workers.here().map(({ state }) => state)).toEqual(['finished']);

    const [here] = workers.here();
    const same = { parent_run_id: runId, root_run_id: runId, agent_id: target, depth: 1 };
    expect(here).toMatchObject({ ...same, state: 'finished', summary: 'It is green', detached: 0 });
    expect(workers.there()).toMatchObject([
      { ...same, run_id: here!.run_id, state: 'finished', detached: 0 },
    ]);
    expect(taintOf(h, here!.session_id).state).toBe('tainted');
    // The card is in the log of the host, and opens the conversation that is here.
    expect(workers.cards(conversationId)).toMatchObject([
      {
        ...{ event: 'finished', workerId: here!.run_id, summary: 'It is green' },
        workerConversationId: here!.worker_conversation_id,
      },
    ]);
    await h.until(() => workers.owed()[0]?.state).toBe('delivered');
  });

  it('L19 AC 27: runs here with `on: desktop`, and what it found crosses a link that broke', async () => {
    const h = await pair();
    const home = homeOf(h);
    const workers = workersOf(h);
    await h.load([
      calls(['delegate', { instruction: 'Look here.', on: 'desktop', wait: true }]),
      said('Thanks'),
    ]);
    await createInProcessClient(h.t.core).test.fakeModel.load({
      connectionId: h.connectionId,
      script: { turns: [{ ...said('Found here'), delayMs: 1_000 }] },
    });
    const { runId } = await home.starts();
    await h.until(() => workers.here()[0]?.state).toBe('running');
    const [worker] = workers.here();
    expect(taintOf(h, worker!.session_id)).toMatchObject({ state: 'tainted' });
    expect(taintOf(h, worker!.session_id).sources).toContain(`host:${h.p.id}`);
    expect(workers.owed()).toMatchObject([{ state: 'running', detached: 0 }]);
    await h.away();
    await h.until(() => workers.owed()[0]?.state).toBe('result_owed');
    // Held when the link broke before the host heard who works on it.
    expect(home.hostStatus(runId)).toMatch(/^(running|held)$/);
    await h.back();
    await h.until(() => home.hostStatus(runId)).toBe('completed');
    expect(home.results(runId)[0]!.text).toContain('Found here');
    expect(workers.owed()).toMatchObject([{ state: 'delivered' }]);
    expect(home.onHost('select 1 from runs')).toHaveLength(1);
  });

  it.each([
    ['desktop', 'goes on', 15_000],
    ['desktop', 'has ended', 10],
    ['host', 'goes on', 15_000],
    ['host', 'has ended', 10],
  ] as const)(
    'L19 AC 27, R4982: on: %s, a caller that lost the answer ends without its worker, which %s and is announced',
    async (on, _state, delayMs) => {
      const h = await pair();
      const home = homeOf(h);
      const workers = workersOf(h);
      const found = { ...said('Found it'), delayMs };
      await h.load([
        calls(['delegate', { instruction: 'Look here.', on }]),
        said('Went on'),
        found,
      ]);
      if (on === 'desktop')
        await createInProcessClient(h.t.core).test.fakeModel.load({
          connectionId: h.connectionId,
          script: { turns: [found] },
        });
      // The link breaks in the transaction that starts the worker.
      const { db } = h.t.core;
      const write = db.write.bind(db);
      db.write = ((fn: never) => {
        const value: unknown = write(fn);
        if (workers.owed().length) {
          db.write = write;
          h.p.server.link.cut({ refuse: true });
        }
        return value;
      }) as typeof db.write;
      const { runId } = await home.starts();
      await h.until(() => home.hostStatus(runId)).toBe('completed');
      expect(home.results(runId)[0]!.text).toContain('deferred');
      await h.until(() => h.p.cores().current(h.p.id)).toBeUndefined();
      expect(workers.owed()).toMatchObject([{ detached: 0 }]);
      await h.back();
      await h.until(() => h.run(runId)?.status).toBe('completed');
      await h.until(() => workers.owed()[0]?.detached).toBe(1);
      // One on the host starts there only now.
      const later = () => {
        h.p.host.clock.advance(500);
        h.t.clock.advance(500);
        return workers.here()[0]?.state;
      };
      await h.until(later).toBe('finished');
      expect(workers.here()).toMatchObject([{ detached: 1, summary: 'Found it' }]);
      const notices = () =>
        home.all("select 1 from inbox_items where title_key = 'inbox.detached_worker_finished'");
      await h.until(() => notices().length).toBe(1);
    },
  );

  it('L19 AC 27: begins there without a link, as its own agent, and the desktop finds it afterwards', async () => {
    const h = await pair();
    const home = homeOf(h);
    const workers = workersOf(h);
    await h.load([
      {
        ...calls(['delegate', { instruction: 'Look for the colour.', label: 'Colours' }]),
        delayMs: MINUTE,
      },
      said('It is green'),
      said('Thanks'),
    ]);
    const { runId, conversationId } = await home.starts();
    await h.away();
    h.p.host.clock.advance(MINUTE);
    await h.until(() => home.hostStatus(runId)).toBe('completed');
    expect(workers.there()).toHaveLength(1);
    expect(workers.here()).toEqual([]);
    await h.back();
    await h.until(() => h.run(runId)?.status).toBe('completed');
    await h.until(() => workers.here()[0]?.state).toBe('finished');
    const [here] = workers.here();
    expect(here).toMatchObject({
      ...{ run_id: workers.there()[0]!.run_id, parent_run_id: runId, root_run_id: runId },
      ...{ agent_id: null, name: 'Colours', summary: 'It is green', depth: 1 },
    });
    expect(taintOf(h, here!.session_id).state).toBe('tainted');
    expect(workers.cards(conversationId)).toMatchObject([
      { event: 'finished', workerConversationId: here!.worker_conversation_id },
    ]);
    const { here: log, there } = h.logs(here!.worker_conversation_id);
    await h.until(() => h.logs(here!.worker_conversation_id).here.length).toBe(there.length);
    expect(log.length).toBeGreaterThan(0);
    expect(
      home.all('select kind, state, grants_run_id from host_runs where run_id = ?', here!.run_id),
      // It has no grants of its own, only those of the agent it works as.
    ).toEqual([{ kind: 'worker', state: 'ended', grants_run_id: runId }]);
  });

  const slowly = { ...said('Too late'), delayMs: 60 * MINUTE };
  const asks = (more: object = {}) => calls(['delegate', { instruction: 'Look.', ...more }]);
  const onDesktop = (h: Pair, turns: object[]) =>
    createInProcessClient(h.t.core).test.fakeModel.load({
      connectionId: h.connectionId,
      script: { turns },
    });

  it('L24b §4.9: ends with its caller, on both computers', async () => {
    const h = await pair();
    const home = homeOf(h);
    const workers = workersOf(h);
    await h.load([asks(), slowly]);
    const { runId } = await home.starts();
    await h.until(() => workers.there()[0]?.state).toBe('running');
    const [there] = workers.there();
    await h.until(() => workers.here()[0]?.state).toBe('running');
    await h.t.client.runs.stop({ runId: runId as `run_${string}` });
    await h.until(() => home.hostStatus(runId)).toBe('cancelled');
    await h.until(() => home.hostStatus(there!.run_id)).toBe('cancelled');
    await h.until(() => workers.here()[0]?.state).toBe('cancelled');
    await h.until(() => workers.owed()[0]?.state).toBe('delivered');

    // The caller is there, and its worker is here.
    await onDesktop(h, [slowly]);
    await h.load([asks({ on: 'desktop' })]);
    const next = await home.starts();
    await h.until(() => workers.here()[1]?.state).toBe('running');
    await h.t.client.runs.stop({ runId: next.runId as `run_${string}` });
    await h.until(() => workers.here()[1]?.state).toBe('cancelled');
    await h.until(() => home.hostStatus(next.runId)).toBe('cancelled');
    await h.until(() => workers.owed()[1]?.state).toBe('delivered');
  });

  it('L24b §4.9: is stopped by a person here, and its caller goes on without it', async () => {
    const h = await pair();
    const home = homeOf(h);
    const workers = workersOf(h);
    await h.load([asks(), slowly, said('Without it')]);
    const { runId } = await home.starts();
    await h.until(() => workers.there()[0]?.state).toBe('running');
    await h.until(() => workers.here()[0]?.state).toBe('running');
    // Its model was asked, so the next answer of the script is the caller's.
    await expect.poll(async () => (await h.calls()).length, POLL).toBe(2);
    const workerId = workers.here()[0]!.run_id as `run_${string}`;
    await h.t.client.workers.stop({ workerId });
    await h.until(() => home.hostStatus(runId)).toBe('completed');
    expect(home.results(runId)[0]!.text).toContain('"state":"cancelled"');
    await h.until(() => workers.here()[0]?.state).toBe('cancelled');
  });

  it('L24b §5.32: one that the host refuses fails for its caller, who does not wait for ever', async () => {
    const h = await pair();
    const home = homeOf(h);
    const workers = workersOf(h);
    await h.load([{ ...asks(), delayMs: 500 }, said('Without it')]);
    const { runId } = await home.starts();
    h.host.exec(`create trigger no_workers before insert on link_runs when new.kind = 'worker'
      begin select raise(abort, 'no'); end`);
    await h.until(() => home.hostStatus(runId)).toBe('completed');
    expect(home.results(runId)[0]!.text).toContain('"state":"failed"');
    expect(workers.here()).toMatchObject([{ state: 'failed' }]);
    expect(workers.there()).toEqual([]);
  });

  it('L24b AC 33: a header of a worker that no run here can have started gets no row', async () => {
    const h = await pair();
    const home = homeOf(h);
    const workers = workersOf(h);
    await h.load([said('First'), slowly]);
    const conversationId = await h.talk();
    const { runId } = await h.send(conversationId, 'Work');
    await h.until(() => h.run(runId)?.status).toBe('completed');
    const first = { conversationId, runId };
    const { target } = await teamOf(h);
    const { mirror_of } = h.mirror(first.conversationId);
    const good = {
      ...{ rootRunId: first.runId, parentRunId: first.runId, kind: 'worker', state: 'queued' },
      ...{ agentId: h.agentId, createdAt: 1 },
    };
    const forged = [
      { ...good, agentId: target },
      { ...good, parentRunId: newId('run') },
      { ...good, rootRunId: newId('run') },
      { ...good, hostSessionId: mirror_of },
      { ...good, runId: first.runId, rootRunId: newId('run') },
    ].map((one) => ({ runId: newId('run'), hostSessionId: newId('ses'), ...one }));
    let sent = false;
    lie(h, 'runs', 'after', (answer: { runs: { runSeq: number }[]; more: boolean }) => {
      if (sent || !answer.runs.length) return answer;
      sent = true;
      const last = answer.runs.at(-1)!;
      // They come before the last run, so none of its events is there yet.
      const before = answer.runs.slice(0, -1);
      return {
        ...answer,
        runs: [
          ...before,
          ...forged.map((one, n) => ({ ...one, runSeq: last.runSeq + n })),
          { ...last, runSeq: last.runSeq + forged.length },
        ],
      };
    });
    const denied = home.denied().length;
    await home.starts();
    expect(sent).toBe(true);
    expect(workers.here()).toEqual([]);
    expect(home.all('select 1 from host_runs')).toHaveLength(2);
    // The name of a run that this desktop has is not a new run, and changes nothing.
    expect(home.denied().slice(denied)).toHaveLength(forged.length - 1);
  });

  it('L24b §5.32: a host takes no worker for a caller that it does not have in that tree', async () => {
    const h = await pair();
    const home = homeOf(h);
    await h.load([asks(), said('Found'), said('Thanks'), slowly]);
    const { runId } = await home.starts();
    await h.until(() => h.run(runId)?.status).toBe('completed');
    const other = await home.starts();
    const [{ bundle }] = home.onHost<{ bundle: string }>(
      "select bundle_json as bundle from link_runs where kind = 'worker'",
    ) as [{ bundle: string }];
    const known = JSON.parse(bundle) as { run: { worker: object }; session: object };
    const again = (worker: object) => ({
      ...known,
      run: { ...known.run, id: newId('run'), worker: { ...known.run.worker, ...worker } },
      session: { ...known.session, conversationId: newId('cnv') },
    });
    const { call } = h.p.cores().current(h.p.id)!;
    const start = (worker: object) =>
      call.hostlink.runs.start({ bundle: again(worker) as never }).then(
        () => 'started',
        (error: { code: string }) => error.code,
      );
    expect(await start({ parentRunId: newId('run') })).toBe('run.not_found');
    expect(await start({ parentRunId: other.runId })).toBe('run.not_found');
    expect(await start({ rootRunId: other.runId })).toBe('run.not_found');
    expect(home.onHost("select 1 from link_runs where kind = 'worker'")).toHaveLength(1);
  });
});

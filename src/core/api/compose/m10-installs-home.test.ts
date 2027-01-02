import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { upload } from './m4-fixture';
import { awaitStatus } from './m4-knowledge-fixture';
import {
  automation,
  fire,
  firedBy,
  give,
  HOUR,
  install,
  installRow,
  onTheHour,
  optIn,
  pass,
  type Pair,
  runsHere,
  together,
} from './m10-autonomy-fixture';
import { calls, homeOf, teamOf, workersOf } from './m10-home-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';

/** What an automation on a host asks of this desktop, which may be away (L24b §5.19, §5.32). */

const TIME = { timeout: 60_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));

/** A second agent, which the words of the automation name. */
async function asksSol(h: Pair) {
  const { target } = await teamOf(h);
  await optIn(h);
  const { id } = await give(h, { prompt: 'Ask @Sol to look for the colour.' });
  return { target, id, home: homeOf(h), workers: workersOf(h) };
}
const asks = (target: string, more: object = {}) =>
  calls(['delegate', { agent_id: target, instruction: 'Look for the colour.', ...more }]);

describe.skipIf(process.platform === 'win32')('an automation that asks from a host', TIME, () => {
  it('L24b AC 54: an agent that came with the install works at once while nobody can be asked', async () => {
    const h = await pair();
    const { target, id, home, workers } = await asksSol(h);
    await h.load([asks(target), said('It is green'), said('Thanks')]);
    await h.away();
    const [{ run_id: runId } = {}] = await fire(h, id, 1);
    const [call] = home.results(runId!);
    expect(call).toMatchObject({ tool: 'delegate', status: 'done' });
    expect(call!.text).toContain('It is green');
    expect(home.waiting()).toEqual([]);
    const same = { agent_id: target, parent_run_id: runId, root_run_id: runId, depth: 1 };
    const [there] = workers.there();
    expect(there).toMatchObject({ ...same, name: 'Sol', state: 'finished', detached: 0 });

    await h.back();
    await h
      .until(() => workers.here())
      .toMatchObject([
        { ...same, run_id: there!.run_id, name: 'Sol', state: 'finished', summary: 'It is green' },
      ]);
    const [here] = workers.here();
    expect(
      home.one('select kind, state, grants_run_id from host_runs where run_id = ?', here!.run_id),
    ).toEqual({ kind: 'worker', state: 'ended', grants_run_id: here!.run_id });
    expect(
      home.one(
        'select agent_id, principal from runs r, (select initiating_principal as principal from runs where id = ?) where id = ?',
        here!.run_id,
        here!.run_id,
      ),
    ).toEqual({ agent_id: target, principal: `agent:${h.agentId}` });
    expect(runsHere(h, id)).toMatchObject([{ status: 'success', run: 'completed' }]);
  });

  it('L24b AC 54: with a link the desktop starts that agent, and only once', async () => {
    const h = await pair();
    const { target, id, home, workers } = await asksSol(h);
    await h.load([asks(target), said('It is green'), said('Thanks')]);
    const [{ run_id: runId } = {}] = await onTheHour(h, id);
    await h.until(() => workers.owed()).toMatchObject([{ state: 'delivered', detached: 0 }]);
    expect(home.results(runId!)).toMatchObject([{ tool: 'delegate', status: 'done' }]);
    expect(home.results(runId!)[0]!.text).toContain('It is green');
    await h.until(() => workers.here().map(({ state }) => state)).toEqual(['finished']);
    expect(workers.here()).toMatchObject([{ agent_id: target, parent_run_id: runId }]);
    expect(workers.there().map(({ run_id: at }) => at)).toEqual([workers.here()[0]!.run_id]);
  });

  const NOTE = { title: 'Colour', content: 'The door is green.', kind: 'fact' } as const;

  it('L24b AC 63: without a link a note waits with how its run was, and a search has what came along', async () => {
    const h = await pair();
    const home = homeOf(h);
    const { memory } = h.t.client;
    const write = (more: object) =>
      memory.create({ ...NOTE, scope: 'agent', agentId: h.agentId, ...more } as never);
    const { value: gate } = await write({ title: 'Gate', content: 'The gate is red.' });
    await write({ title: 'Gate pin', content: 'The gate has a lock.', pinned: true });
    await write({
      title: 'Our gate',
      content: 'The gate of all.',
      scope: 'workspace',
      agentId: undefined,
    });
    const { value: dirty } = await write({ title: 'Gate rumour', content: 'The gate is open.' });
    h.t.db.prepare('update memories set tainted = 1 where id = ?').run(dirty.id);
    await optIn(h);
    const { id } = await give(h, { prompt: 'Look at the gate.' });
    await h.load([
      calls(
        ['remember', NOTE],
        ['memory_search', { query: 'gate' }],
        ['knowledge_search', { query: 'gate' }],
      ),
      said('Done'),
    ]);
    await h.away();
    const [{ run_id: runId } = {}] = await fire(h, id, 1);
    const [kept, found, unknown] = home.results(runId!);
    expect(kept).toMatchObject({ tool: 'remember', status: 'done' });
    expect(JSON.parse(kept!.text)).toMatchObject({ memory_id: null, status: 'deferred' });
    expect(found).toMatchObject({ tool: 'memory_search', status: 'done' });
    const { items } = JSON.parse(found!.text) as { items: { memory_id: string }[] };
    expect(items.map(({ memory_id: at }) => at).sort()).toEqual(
      (await memory.list({ agentId: h.agentId })).items
        .filter(({ title }) => ['Gate', 'Gate pin'].includes(title))
        .map(({ id: at }) => at)
        .sort(),
    );
    expect(unknown).toMatchObject({ status: 'failed', code: 'host.home_unreachable' });
    // The run began with the one that is not pinned.
    const [first] = await h.calls();
    expect(JSON.stringify(first)).toContain(`Recalled memory:\\n- [fact] ${gate.title}`);
    expect(home.onHost(`select tool_name from tool_calls where run_id = '${runId!}'`)).toHaveLength(
      3,
    );
    expect(
      home.onHost(
        `select service, state, taint_state, instruction_source, unattended, chain_depth, mode
           from deferred_home_calls`,
      ),
    ).toEqual([
      {
        ...{ service: 'remember', state: 'pending', taint_state: 'clean' },
        ...{ instruction_source: 'owner', unattended: 1, chain_depth: 0, mode: 'ask' },
      },
    ]);
    expect(home.memories().filter(({ title }) => title === NOTE.title)).toEqual([]);

    await h.back();
    // It asks here for the yes that the note needs, and says it once.
    await h.until(() => home.kept().map(({ outcome }) => outcome)).toEqual(['pending_approval']);
    const pending = { kind: 'memory.write', run_id: runId, state: 'pending' };
    expect(home.approvals()).toMatchObject([pending]);
    await h.away();
    await h.back();
    await h.until(() => home.waiting().map(({ state }) => state)).toEqual(['stored']);
    const [{ id: approvalId } = {}] = home.approvals();
    expect(home.approvals()).toHaveLength(1);
    await h.t.client.approvals.answer({ approvalId: approvalId as never, answer: 'allow-once' });
    await h.until(() => home.kept()).toMatchObject([{ outcome: 'applied' }]);
    expect(home.memories().filter(({ title }) => title === NOTE.title)).toMatchObject([
      { agent_id: h.agentId, status: 'active' },
    ]);
  });

  it('L24b AC 63: the passages that the person let onto hosts are searched there, until the next link says otherwise', async () => {
    const h = await pair();
    const home = homeOf(h);
    const { knowledge, memory } = h.t.client;
    async function file(name: string, text: string) {
      const uploads = [await upload(h.t.client, name, Buffer.from(text))];
      const { value } = await knowledge.addFiles({ agentId: h.agentId, uploads });
      const { id } = value.items[0]!;
      await awaitStatus(h.t, id, 'indexed');
      return id;
    }
    const gates = await file('gates.md', '# Gates\n\nThe north gate opens at seven.');
    await file('secret.md', '# Secret\n\nThe south gate opens at nine.');
    await knowledge.setHostCopy({ id: gates, enabled: true });
    const { value: note } = await memory.create({
      ...{ title: 'Gate', content: 'The gate is red.', kind: 'fact', pinned: false },
      ...{ scope: 'agent', agentId: h.agentId },
    });
    await optIn(h);
    const { id } = await install(h, await automation(h, { prompt: 'When opens the gate?' }), true);
    const look = [
      calls(['knowledge_search', { query: 'gate' }], ['memory_search', { query: 'gate' }]),
      said('At seven'),
    ];
    await h.load([...look, ...look]);
    await h.away();
    const [{ run_id: first } = {}] = await fire(h, id, 1);
    const [passages, notes] = home.results(first!);
    expect(passages).toMatchObject({ tool: 'knowledge_search', status: 'done' });
    expect(passages!.text).toContain('The north gate opens at seven.');
    expect(passages!.text).not.toContain('south');
    expect(notes!.text).toContain('The gate is red.');
    const [request] = await h.calls();
    expect(JSON.stringify(request)).toContain('The north gate opens at seven.');
    expect(home.onHost('select state from session_taint')).toEqual([{ state: 'exposed' }]);

    const sent = () => home.onHost('select template_sha256 from link_installs');
    const before = sent();
    await memory.delete({ ids: [note.id] });
    await knowledge.setHostCopy({ id: gates, enabled: false });
    await h.back();
    await h.until(sent).not.toEqual(before);
    await h.until(() => installRow(h, id)).toMatchObject({ state: 'installed', last_error: null });
    await h.away();
    const runs = await fire(h, id, 2);
    const second = runs.map(({ run_id: at }) => at).find((at) => at !== first);
    const texts = home.results(second!).map(({ text }) => text);
    expect(texts).toHaveLength(2);
    expect(texts.join()).not.toMatch(/seven|red/);
  });

  const comment = (task_id: string) =>
    ['task_comment', { task_id, text: 'It is painted' }] as [string, object];
  const comments = (h: Pair) =>
    homeOf(h).all<{ text: string }>('select text from task_events where text is not null');
  /** What `look` says each time that a row comes into this table of the desktop. */
  function seen(h: Pair, table: string, look: string) {
    h.t.db.exec(`create table zz_${table} (said text);
      create trigger zz_on_${table} after insert on ${table}
        begin insert into zz_${table} select ${look}; end;`);
    return () => h.t.db.prepare(`select said from zz_${table}`).pluck().all() as string[];
  }

  it('L24b AC 69: a run that is over has its row before its calls come, and so has its helper', async () => {
    const h = await pair({ writes: true });
    const { target } = await teamOf(h, true);
    const { value: task } = await h.t.client.tasks.create({ title: 'Paint the door' });
    await optIn(h);
    const { id } = await give(h, { prompt: 'Ask @Sol to paint the door.' });
    const work = { agent_id: target, instruction: 'Paint the door.' };
    await h.load([
      calls(['remember', NOTE], ['delegate', work]),
      calls(comment(task.id)),
      said('Painted'),
      said('Done'),
    ]);
    await h.away();
    const [{ run_id: runId, status } = {}] = await fire(h, id, 1);
    expect(status).toBe('success');
    const home = homeOf(h);
    const [helper] = workersOf(h).there();
    expect(home.waiting().map(({ service }) => service)).toEqual(['remember', 'task_comment']);
    const rows = seen(
      h,
      'host_home_calls',
      `new.run_id || ' ' || (select state from host_runs where run_id = new.run_id)`,
    );

    await h.back();
    await h.until(rows).toEqual([`${runId!} ended`, `${helper!.run_id} ended`]);
    await h.until(() => comments(h)).toEqual([{ text: 'It is painted' }]);
    const [{ id: approvalId } = {}] = home.approvals();
    await h.t.client.approvals.answer({ approvalId: approvalId as never, answer: 'allow-once' });
    const kept = () => home.memories().filter(({ title }) => title === NOTE.title);
    await h.until(kept).toMatchObject([{ status: 'active' }]);
    await h.away();
    await h.back();
    await h.until(() => home.waiting().every(({ state }) => state === 'stored')).toBe(true);
    expect([rows(), comments(h), kept()].map(({ length }) => length)).toEqual([2, 1, 1]);
  });

  it('L24b AC 86: a run that begins during a reconnect is read before its calls, and before its search is judged', async () => {
    const h = await pair({ writes: true });
    const home = homeOf(h);
    await h.t.client.memory.create({ ...NOTE, title: 'Of all', scope: 'workspace' } as never);
    await optIn(h);
    const { id } = await give(h);
    await h.load([
      calls(['remember', NOTE], ['memory_search', { query: 'green door' }]),
      said('Done'),
    ]);
    await h.away();
    const { clock } = h.p.host;
    await pass(h, HOUR - (clock.now() % HOUR) - 2_000, HOUR / 4);
    expect(firedBy(h, id)).toEqual([]);
    h.p.cores().step({
      ...{ number: 5, name: 'the hour comes' },
      async run() {
        clock.advance(3_000);
        await h.until(() => home.waiting().length).toBe(1);
      },
    });
    const rows = seen(
      h,
      'host_home_calls',
      `new.run_id || ' ' || (select count(*) from host_runs where run_id = new.run_id)`,
    );
    await h.back();
    const [{ run_id: runId } = {}] = firedBy(h, id);
    await h.until(rows).toEqual([`${runId!} 1`]);
    await h.until(() => home.results(runId!).length).toBe(2);
    const [wrote, found] = home.results(runId!);
    // The answer of the desktop comes after it, and may be there already.
    const [first] = wrote!.text.split('\n');
    expect(JSON.parse(first!)).toMatchObject({ status: 'deferred' });
    // Only this desktop has the note of all agents.
    expect(found!.text).toContain('Of all');
    expect(home.approvals()).toMatchObject([{ kind: 'memory.write', run_id: runId }]);
  });

  it('L24b AC 86: the log of a helper comes when its row is here, and the log of its caller stays live', async () => {
    const h = await pair();
    const { target, id, home } = await asksSol(h);
    await h.load([asks(target), said('It is green'), said('Thanks')]);
    const events = seen(
      h,
      'session_events',
      `iif(new.run_id is null, 'none', (select count(*) from host_runs where run_id = new.run_id))`,
    );
    h.t.db.exec(`create table zz_states (state text);
      create trigger zz_on_states after update of sync_state on sessions
        begin insert into zz_states values (new.sync_state); end;`);
    await together(h, HOUR);
    await h
      .until(() =>
        workersOf(h)
          .here()
          .map(({ state }) => state),
      )
      .toEqual(['finished']);
    await h.until(() => runsHere(h, id)).toMatchObject([{ run: 'completed' }]);
    expect(events().filter((said) => said === '1').length).toBeGreaterThan(5);
    expect(events()).not.toContain('0');
    expect(home.all('select * from zz_states where state <> ?', 'live')).toEqual([]);
  });
});

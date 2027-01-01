import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { newId, seq as numbers } from './m10-home-fixture';
import { homeOf, type Pair } from './m10-home-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';

/** A host that lies about who asks, for what, and how (L24b §3.2, §5.19). */

const TIME = { timeout: 30_000 };
const HOUR = 3_600_000;
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const input = { title: 'Colour', content: 'The door is green.', kind: 'fact' };
const slowly = { ...said('Slowly'), delayMs: 24 * HOUR };

async function working(h: Pair) {
  const home = homeOf(h);
  await h.load([slowly]);
  const { runId, conversationId } = await home.starts();
  const call = { rootRunId: runId, runId, callId: newId('stp') } as never as {
    rootRunId: `run_${string}`;
    runId: `run_${string}`;
    callId: string;
  };
  return { home, runId, conversationId, call };
}
const refused = (work: Promise<unknown>) =>
  work.then(
    () => 'done',
    (error: { code: string }) => error.code,
  );

describe.skipIf(process.platform === 'win32')('a host that lies', TIME, () => {
  it('L24b AC 33: names a run that is not one of its own, or something that the run was not given', async () => {
    const h = await pair({ writes: true });
    const { home, call } = await working(h);
    const { memory, knowledge, tasks, mcp, blobs, routines, workers } = home.raw;
    const stranger = newId('run') as `run_${string}`;
    const op = 'remember' as const;
    expect(await refused(memory.write({ ...call, op, runId: stranger, input }))).toBe(
      'rpc.forbidden',
    );
    expect(await refused(memory.write({ ...call, op, rootRunId: stranger, input }))).toBe(
      'rpc.forbidden',
    );
    const { rootRunId, runId } = call;
    const search = knowledge.search({
      ...{ rootRunId, runId, query: 'door', limit: 5 },
      itemIds: [newId('kno') as `kno_${string}`],
    });
    expect(await refused(search)).toBe('rpc.forbidden');
    const denied = home.denied();
    expect(denied.map(({ service, reason }) => [service, reason])).toEqual([
      ...[
        ['memory.write', 'unknown_run'],
        ['memory.write', 'unknown_run'],
      ],
      ['knowledge.search', 'not_granted'],
    ]);
    // Neither the text nor the name of a memory is in the log.
    expect(JSON.stringify(denied)).not.toContain('green');
    // A tool that is not one of the service, and one that the agent does not have here.
    expect(await refused(tasks.call({ ...call, tool: 'write_file', input: {} }))).toMatch(
      /rpc\.(forbidden|invalid_input)/,
    );
    expect(
      await refused(
        mcp.call({
          ...{ ...call, serverId: newId('mcp') as `mcp_${string}`, tool: 'post', input: {} },
          hostDecision: { verdict: 'allow', taint: [] },
        }),
      ),
    ).toBe('rpc.forbidden');
    expect(
      await refused(
        blobs.read({ rootRunId, runId, id: `blb_${'0'.repeat(64)}`, offset: 0, length: 9 }),
      ),
    ).toBe('rpc.forbidden');
    expect(
      await refused(
        workers.start({
          ...{ ...call, tool: 'delegate' },
          input: { agent_id: newId('agt'), instruction: 'Do it' },
        }),
      ),
    ).toBe('rpc.forbidden');
    expect(
      await refused(
        routines.call({ ...call, tool: 'routine_delete', input: { routine_id: newId('aut') } }),
      ),
    ).toBe('rpc.forbidden');
    expect(home.memories()).toEqual([]);
    expect(home.kept()).toEqual([]);
  });

  it('L24b AC 87, AC 92: asks for a sign-in, and gets none, also not when it asks again', async () => {
    const h = await pair();
    const { home, call } = await working(h);
    const secretRef = `secret://${newId('sec')}` as const;
    const page = { origin: 'https://example.com', frameOrigin: 'https://example.com' };
    const fill = { ...call, ...page, secretRef, fields: ['password' as const] };
    expect(await refused(home.raw.vault.requestFill(fill))).toBe('rpc.forbidden');
    expect(home.denied()).toMatchObject([
      { service: 'vault.requestFill', reason: 'not_granted', callId: call.callId },
    ]);
    // Also for one that the grants name and this desktop does not have.
    h.t.db
      .prepare(
        `update host_runs set home_grants = json_set(home_grants, '$.vaultEntries', json_array(?))`,
      )
      .run(secretRef);
    const sent = h.linkCalls().filter((name) => name.endsWith('runs.credentials')).length;
    const no = { status: 'denied', code: 'computer.secret_not_on_host' };
    expect(await home.raw.vault.requestFill(fill)).toEqual(no);
    expect(await home.raw.vault.requestFill(fill)).toEqual(no);
    expect(h.linkCalls().filter((name) => name.endsWith('runs.credentials'))).toHaveLength(sent);
    // The host takes no value that nobody there would fill and forget.
    const lent = h.p
      .cores()
      .current(h.p.id)!
      .call.hostlink.runs.credentials({
        runId: call.runId,
        credentials: [
          {
            ...{ ref: secretRef, kind: 'vault-fill', value: 'never-kept', ttlMs: 30_000 },
            fillCallId: call.callId,
          },
        ],
      } as never);
    expect(await refused(lent)).toBe('rpc.forbidden');
  });

  it('L24b AC 33: says that nothing is tainted, and is asked all the same; a repeat 48 h later writes nothing new', async () => {
    const h = await pair({ writes: true });
    const { home, call } = await working(h);
    const write = { ...call, op: 'remember' as const, input: { ...input, scope: 'workspace' } };
    const first = await home.raw.memory.write(write);
    expect(first.result).toMatchObject({ status: 'pending_approval' });
    expect(home.approvals()).toMatchObject([{ kind: 'memory.write', state: 'pending' }]);
    await h.away();
    h.t.clock.advance(48 * HOUR);
    await h.back();
    expect(await home.raw.memory.write(write)).toMatchObject({
      result: { status: 'pending_approval' },
    });
    expect(home.memories()).toHaveLength(1);
    expect(home.approvals()).toHaveLength(1);
    // The same name for something else gets the first answer and does nothing.
    const other = await home.raw.memory.write({ ...write, input: { ...input, title: 'Other' } });
    expect(other.result).toEqual(first.result);
    expect(home.memories()).toMatchObject([{ title: 'Colour' }]);
  });

  it('L09 AC 64: a replay is decided with what was true when it was recorded, never with less than is known here', async () => {
    const h = await pair({ writes: true });
    const { home, call } = await working(h);
    const replay = {
      ...{ seq: 1, recordedAt: h.t.clock.now() - HOUR, taint: 'clean' as const, sources: [] },
      ...{ instructionSource: 'owner' as const, unattended: false, mode: 'full-access' },
      chainDepth: 0,
    };
    const answer = await home.raw.memory.write({ ...call, op: 'remember', input, replay });
    expect(answer.result).toMatchObject({ status: 'pending_approval' });
    expect(numbers(home)).toEqual([1]);
  });
});

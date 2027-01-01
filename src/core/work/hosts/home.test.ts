import { expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import { createHome } from './home';
import type { HomeTools } from './home-tools';
import type { HomeCall, HostWorkDeps, StoredCall } from './ports';

/** What is kept of a call, and for whom (L18 §5.13.5). The owners of the tools are stubs. */

const DAY = 24 * 3_600_000;
const id = (kind: string) => `${kind}_01KDVDNA0047C4FEZDQK8YZGKW`;

function setup(patch: Partial<HomeTools> = {}, ended = true) {
  const { db, clock } = migratedTestDb();
  const calls = new Map<string, StoredCall>();
  const log: string[] = [];
  const events: string[] = [];
  const home: HomeTools = {
    caller: () => ({ agentId: 'a', sessionId: 's', rootRunId: id('run'), ended }),
    parse: (_tool, input) => input,
    raise: () => void log.push('raise'),
    decide: () => ({ decision: 'allow', reasons: [] }),
    tasks: () => ({ output: { ok: true }, untrusted: false }),
    routines: () => ({ output: {}, untrusted: false }),
    alone: () => Promise.resolve({ output: {}, pending: false }),
    delegate: (_tx, _request, how) => {
      log.push(`delegate ${JSON.stringify(how)}`);
      return { workerRunId: 'w', sessionId: 's' };
    },
    channel: () => ({ output: {}, worker: null }),
    workerResult: () => undefined,
    rootSpent: () => false,
    ...patch,
  };
  const deps = {
    db,
    clock,
    home,
    events: { append: (_tx: unknown, event: { name: string }) => void events.push(event.name) },
    domainBus: { publish: () => undefined },
    seam: {
      host: () => ({ clockAhead: 0 }),
      place: () => 'host',
      calls: {
        find: (_host: string, callId: string) => calls.get(callId),
        save: (_tx: unknown, call: StoredCall) => void calls.set(call.callId, call),
        applied: () => 0,
      },
    },
  } as unknown as HostWorkDeps;
  const recorded = (ago: number) => ({
    recordedAt: clock.now() - ago,
    taint: 'clean',
    sources: [],
    instructionSource: 'owner',
    unattended: true,
    mode: 'ask',
    chainDepth: 0,
    waits: false,
  });
  const call = (more: Partial<HomeCall> = {}) => ({
    hostId: id('hst'),
    callId: 'c1',
    rootRunId: id('run'),
    runId: id('run'),
    tool: 'delegate',
    input: { instruction: 'x' },
    ...more,
  });
  return { home: createHome(deps), calls, log, call, recorded };
}

it('L19 AC 28: a tree whose budget is spent starts nobody by itself', async () => {
  const x = setup({ rootSpent: () => true });
  const answer = await x.home.call(x.call({ replay: x.recorded(3_600_000) as never }));
  expect(answer).toEqual({ status: 'needs_user' });
  expect(x.log).toEqual(['raise']);
});

it('L19 AC 28: a day old is still in time, and a moment more is not', async () => {
  const x = setup();
  const day = x.call({ replay: x.recorded(DAY) as never });
  expect(await x.home.call(day)).toMatchObject({ status: 'worker' });
  const more = x.call({ callId: 'c2', replay: x.recorded(DAY + 1) as never });
  expect(await x.home.call(more)).toEqual({ status: 'needs_user' });
  expect(x.log.filter((line) => line.startsWith('delegate'))).toEqual(['delegate "alone"']);
});

it('L18 AC 43: a fault is no answer, so the host sends the call again', async () => {
  let broken = true;
  const x = setup({
    tasks: () => {
      if (broken) throw new KodaError('core.internal');
      return { output: 1, untrusted: false };
    },
  });
  const call = x.call({ tool: 'task_comment', replay: x.recorded(1) as never });
  await expect(x.home.call(call)).rejects.toMatchObject({ code: 'core.internal' });
  expect(x.calls.size).toBe(0);
  broken = false;
  expect(await x.home.call(call)).toMatchObject({ status: 'done', output: 1 });
});

it('L09 §5.4: what needs a yes waits for the person when nobody is there to ask', async () => {
  const x = setup({ decide: () => ({ decision: 'ask', reasons: [] }) }, false);
  const call = x.call({ tool: 'task_update', replay: x.recorded(1) as never });
  expect(await x.home.call(call)).toEqual({ status: 'needs_user' });
  expect(x.calls.get('c1')?.payload).toMatchObject({ tool: 'task_update' });
  const answer = await x.home.resolve(id('hst'), 'c1', 'apply', 'local-desktop');
  expect(answer).toMatchObject({ status: 'done' });
  expect(x.calls.get('c1')?.payload).toBeNull();
});

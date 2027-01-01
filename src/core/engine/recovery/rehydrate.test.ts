import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import type { ToolCallOutcome } from '../../tools';
import { engineHarness, type EngineHarness } from '../runs/testing';
import { drainRuns } from './drain';
import type { CallRunner, CallWaits } from './ports';
import { recoveryHarness } from './testing';

/**
 * L06 §6.1 step 6 (rows 23a, 35) and L08 AC 22: calls the dead Core left `awaiting_approval` are
 * re-attached to their approvals at boot and run once, under their own step id, before the run
 * driver continues the run; and the drain of L01 §5.5 (row 32).
 */

let h: EngineHarness;
let r: ReturnType<typeof recoveryHarness>;
let dm: string;
const waits = new Map<string, (answer: string) => void>();
const ran: string[] = [];
let finish: (() => void) | undefined;

const fakeWaits: CallWaits = {
  wait: (approvalId, signal) =>
    new Promise((resolve) => {
      waits.set(approvalId, resolve);
      signal.addEventListener('abort', () => resolve('cancelled'), { once: true });
    }),
};
const fakeCalls: CallRunner = {
  run(call) {
    ran.push(call.stepId);
    const done: ToolCallOutcome = { status: 'done', modelResult: 'ok', errorCode: null };
    if (!finish) return Promise.resolve(done);
    return new Promise((resolve) => {
      finish = () => resolve(done);
    });
  },
};

beforeEach(() => {
  waits.clear();
  ran.length = 0;
  finish = undefined;
  h = engineHarness(migratedTestDb());
  dm = h.addAgent('Ada', { taskLimit: 8 }).conversationId;
  r = recoveryHarness(h, { waits: fakeWaits, calls: fakeCalls, autoResume: 'off' });
});
afterEach(() => {
  r.rehydration.close();
  h.close();
});

const BOOT = { bootId: '2', previousShutdown: 'running' as const, previousBootStable: true };

/** What A does on an answer: the row, the run (row 9 / 23a), then the call's waiter. */
function answer(runId: string, approvalId: string) {
  h.db.write((tx) =>
    tx.conn
      .prepare("update approvals set state = 'answered', answer = 'allow-once' where id = ?")
      .run(approvalId),
  );
  h.core.transitions.apply(runId, 'answered', 'local-desktop', { slotFree: true });
  waits.get(approvalId)?.('allow-once');
}

describe('native waits after a restart (L06 §6.1 step 6)', () => {
  it('L06 AC 38, L08 AC 22: a waiting_approval run survives; answering runs the call once, then the driver goes on', async () => {
    const runId = r.runIn(dm, 'waiting_approval');
    const stepId = r.callIn(runId, { status: 'awaiting_approval', classes: ['write'] });
    const approvalId = r.approvalFor(runId, stepId);
    r.driver.started.length = 0;
    const report = r.boot.recover(BOOT);
    expect(report.rehydrated).toEqual([runId]);
    expect(h.status(runId)).toBe('waiting_approval');
    expect(ran).toEqual([]);

    answer(runId, approvalId);
    await vi.waitFor(() => expect(r.driver.started).toEqual([runId]));
    expect(ran).toEqual([stepId]);
    expect(h.status(runId)).toBe('running');
  });

  it('N1: recovery passes only the recorded identity, never the stored display copy', async () => {
    const runId = r.runIn(dm, 'waiting_approval');
    const stepId = r.callIn(runId, { status: 'awaiting_approval', classes: ['write'] });
    const approvalId = r.approvalFor(runId, stepId);
    h.db.write((tx) =>
      tx.conn
        .prepare('update tool_calls set args_json = ? where step_id = ?')
        .run(JSON.stringify({ truncated: true }), stepId),
    );
    const observed = vi.spyOn(fakeCalls, 'run');
    try {
      r.boot.recover(BOOT);
      answer(runId, approvalId);
      await vi.waitFor(() => expect(observed).toHaveBeenCalledOnce());
      expect(observed.mock.calls[0]?.[0]).toMatchObject({ runId, stepId });
      expect(observed.mock.calls[0]?.[0].args).toEqual({});
    } finally {
      observed.mockRestore();
    }
  });

  it('L06 AC 67 (row 23a): an answer while interrupted is applied when the run is resumed, before the model', async () => {
    finish = () => undefined;
    const runId = r.runIn(dm, 'running');
    const stepId = r.callIn(runId, { status: 'awaiting_approval', classes: ['write'] });
    const approvalId = r.approvalFor(runId, stepId);
    r.driver.started.length = 0;
    r.boot.recover(BOOT);
    expect(h.status(runId)).toBe('interrupted');

    answer(runId, approvalId);
    await Promise.resolve();
    expect(h.status(runId)).toBe('interrupted');
    expect(ran).toEqual([]);

    h.core.commands.resume(runId, 'local-desktop');
    h.core.scheduler.pass();
    await vi.waitFor(() => expect(ran).toEqual([stepId]));
    // The driver waits for the call's result before it calls the model.
    expect(r.driver.started).toEqual([]);
    finish?.();
    await vi.waitFor(() => expect(r.driver.started).toEqual([runId]));
  });

  it('a call still pending when the resumed run is dispatched puts it back in waiting_approval (row 6)', async () => {
    const runId = r.runIn(dm, 'running');
    const stepId = r.callIn(runId, { status: 'awaiting_approval', classes: ['write'] });
    r.approvalFor(runId, stepId);
    r.driver.started.length = 0;
    r.boot.recover(BOOT);
    h.core.commands.resume(runId, 'local-desktop');
    h.core.scheduler.pass();
    await vi.waitFor(() => expect(h.status(runId)).toBe('waiting_approval'));
    expect(r.driver.started).toEqual([]);
  });

  it('an answered call of a dispatched run that the pipeline denies leaves the driver to continue', async () => {
    const runId = r.runIn(dm, 'running');
    const stepId = r.callIn(runId, { status: 'awaiting_approval', classes: ['write'] });
    r.approvalFor(runId, stepId, 'expired');
    r.driver.started.length = 0;
    r.boot.recover(BOOT);
    h.core.commands.resume(runId, 'local-desktop');
    h.core.scheduler.pass();
    await vi.waitFor(() => expect(r.driver.started).toEqual([runId]));
    expect(ran).toEqual([stepId]);
  });
});

describe('the run half of the quit drain (L01 §5.5)', () => {
  it('quits the driver, and a run dispatched during the drain is interrupted (row 32), not driven', async () => {
    const runId = r.runIn(dm, 'queued');
    await drainRuns({ clock: h.clock, driver: r.driver, rehydration: r.rehydration }, 12_000);
    expect(r.driver.quits).toBe(1);
    r.driver.started.length = 0;
    h.core.scheduler.pass();
    expect(h.run(runId)).toMatchObject({ status: 'interrupted', recovery_count: 0 });
    expect(r.driver.started).toEqual([]);
  });

  it('gives up waiting at the budget', async () => {
    const stuck = { ...r.driver, quit: () => new Promise<void>(() => undefined) };
    const drained = drainRuns({ clock: h.clock, driver: stuck, rehydration: r.rehydration }, 50);
    h.clock.advance(50);
    await expect(drained).resolves.toBeUndefined();
  });
});

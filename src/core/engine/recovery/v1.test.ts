import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeClock } from '../../kernel';
import { migratedTestDb } from '../../db/testing';
import { engineHarness, type EngineHarness } from '../runs/testing';
import { createCrash, CRASH_DELAY_MS } from './crash';
import { autoResumes, AUTO_RESUME_WINDOW_MS } from './policy';
import { recoveryHarness } from './testing';
import { createRunsV1 } from './v1';

let h: EngineHarness;
let r: ReturnType<typeof recoveryHarness>;
let agentId: string;
beforeEach(() => {
  h = engineHarness(migratedTestDb());
  agentId = h.addAgent('Ada', { taskLimit: 8 }).agentId;
  r = recoveryHarness(h, { autoResume: 'off' });
});
afterEach(() => {
  r.rehydration.close();
  h.close();
});

const v1 = () =>
  createRunsV1({
    db: h.db,
    stop: (runId, principal) => void h.core.commands.stop({ runId }, principal),
  });

describe('system.v1.listRuns / stopRuns (L01 §3.3)', () => {
  it('lists the active runs by class, oldest first, with ISO start times', () => {
    const running = r.runIn(h.extraConversation(agentId), 'running');
    const waiting = r.runIn(h.extraConversation(agentId), 'waiting_input');
    const held = r.runIn(h.extraConversation(agentId), 'held');
    r.runIn(h.extraConversation(agentId), 'interrupted');
    const all = v1().listRuns(undefined).items;
    expect(all.map((i) => i.runId)).toEqual([running, waiting, held]);
    expect(all[0]).toMatchObject({
      state: 'running',
      agentId,
      startedAt: '1970-01-01T00:00:00.000Z',
    });
    expect(
      v1()
        .listRuns(['waiting'])
        .items.map((i) => i.state),
    ).toEqual(['waiting_input']);
    expect(v1().listRuns(['queued']).items).toEqual([]);
  });

  it('stops the runs named (row 24, with the caller as principal) and counts the ones it ended', () => {
    const a = r.runIn(h.extraConversation(agentId), 'running');
    const b = r.runIn(h.extraConversation(agentId), 'waiting_approval');
    const done = r.runIn(h.extraConversation(agentId), 'completed');
    expect(v1().stopRuns([a, done, 'run_unknown'], 'local-desktop')).toEqual({ stopped: 1 });
    expect(h.run(a)).toMatchObject({ status: 'cancelled', error_code: 'run.user_stopped' });
    expect(h.status(b)).toBe('waiting_approval');
    expect(v1().stopRuns(undefined, 'local-desktop')).toEqual({ stopped: 1 });
    expect(h.status(b)).toBe('cancelled');
    expect(v1().stopRuns(undefined, 'local-desktop')).toEqual({ stopped: 0 });
  });
});

describe('test.crash (L28 §5.6)', () => {
  it('kills the Core once, after the reply; other processes are refused', () => {
    const clock = new FakeClock();
    let kills = 0;
    const crash = createCrash({ clock, kill: () => (kills += 1) });
    expect(crash.crash('core')).toEqual({ ok: true });
    expect(crash.crash('core')).toEqual({ ok: true });
    expect(kills).toBe(0);
    clock.advance(CRASH_DELAY_MS);
    expect(kills).toBe(1);
    expect(() => crash.crash('renderer')).toThrow(
      expect.objectContaining({ code: 'rpc.invalid_input' }),
    );
  });
});

describe('the resume policy (L06 §6.1 step 7)', () => {
  const at = {
    autoResume: 'safe' as const,
    killEngaged: false,
    safeMode: false,
    previousBootStable: true,
    now: AUTO_RESUME_WINDOW_MS * 2,
  };
  const run = { hasUnknownStep: false, interruptedAt: at.now - 1, recoveryCount: 1 };

  it('resumes only a recent, once-recovered run without unknown steps after a stable boot', () => {
    expect(autoResumes(run, at)).toBe(true);
    expect(autoResumes({ ...run, recoveryCount: 0 }, at)).toBe(true);
    expect(autoResumes({ ...run, recoveryCount: 2 }, at)).toBe(false);
    expect(autoResumes({ ...run, hasUnknownStep: true }, at)).toBe(false);
    expect(autoResumes({ ...run, interruptedAt: at.now - AUTO_RESUME_WINDOW_MS }, at)).toBe(false);
    expect(autoResumes({ ...run, interruptedAt: null }, at)).toBe(false);
    expect(autoResumes(run, { ...at, previousBootStable: false })).toBe(false);
    expect(autoResumes(run, { ...at, autoResume: 'off' })).toBe(false);
    expect(autoResumes(run, { ...at, killEngaged: true })).toBe(false);
    expect(autoResumes(run, { ...at, safeMode: true })).toBe(false);
  });
});

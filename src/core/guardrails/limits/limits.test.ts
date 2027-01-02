import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEventStore } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { createDomainBus, isKodaError, type DomainBus } from '../../kernel';
import { AGENT, TEST_LIMITS, fakeVault, tid } from '../approvals/testing';
import { fakeCovered } from '../kill-switch/testing';
import { createLimits, type LimitsService } from './service';

const MIN = 60_000;
const RUN = tid('run', 1);
const CALL = { toolName: 'shell', argsDigest: 'a'.repeat(64) };

let t: MigratedTestDb;
let vault: ReturnType<typeof fakeVault>;
let bus: DomainBus;
let limits: LimitsService;

beforeEach(() => {
  t = migratedTestDb();
  vault = fakeVault(true);
  bus = createDomainBus();
  limits = createLimits({
    db: t.db,
    feed: t.feed,
    clock: t.clock,
    bus,
    covered: fakeCovered(() => vault.state.unlocked),
    vault,
    events: createEventStore({ db: t.db, clock: t.clock, ids: t.ids }),
    agentOf: () => AGENT,
  });
});
afterEach(() => t.close());

const reached = () =>
  t.db.conn.prepare("select count(*) from events where name = 'limit.reached'").pluck().get();

async function code(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (error) {
    return isKodaError(error) ? error.code : String(error);
  }
  return undefined;
}

describe('settings', () => {
  it('reads the registry defaults', () => {
    expect(limits.get()).toMatchObject({
      identicalCalls: TEST_LIMITS.identicalCalls,
      repeatedCallResults: TEST_LIMITS.repeatedCallResults,
      consecutiveFailures: TEST_LIMITS.consecutiveFailures,
    });
  });

  it('a signed write stores the value with its MAC and emits settings.changed', async () => {
    const changed: string[] = [];
    bus.on('settings.changed', (e) => changed.push(e.key));
    const out = await limits.set({ identicalCalls: 5 }, 'local-desktop');
    expect(out.value.identicalCalls).toBe(5);
    const row = t.db.conn
      .prepare("select value, mac from settings where key = 'guardrails.limits.identicalCalls'")
      .get();
    expect(row).toEqual({ value: '5', mac: 'mac:settings:guardrails.limits.identicalCalls' });
    expect(changed).toEqual(['guardrails.limits.identicalCalls']);
  });

  it('rejects an out-of-range value', async () => {
    await expect(code(limits.set({ identicalCalls: 99 }, 'local-desktop'))).resolves.toBe(
      'limit.out_of_range',
    );
  });

  it('while locked a lowering goes to the overlay and a raise fails vault.locked', async () => {
    vault.state.unlocked = false;
    const out = await limits.set({ consecutiveFailures: 5 }, 'local-desktop');
    expect(out.value.consecutiveFailures).toBe(5);
    await expect(code(limits.set({ consecutiveFailures: 20 }, 'local-desktop'))).resolves.toBe(
      'vault.locked',
    );
  });
});

describe('loop limits', () => {
  const begin = (fields: Partial<Parameters<LimitsService['loop']['begin']>[1]> = {}) =>
    limits.loop.begin(RUN, { maxSteps: 3, maxRunMinutes: 30, unattended: false, ...fields });

  it('L09 AC 29: the identicalCalls + 1th identical call returns repeated_call; the third such result fails loop_detected', async () => {
    begin({ maxSteps: 100 });
    const n = TEST_LIMITS.identicalCalls;
    for (let i = 0; i < n; i += 1)
      expect(limits.loop.beforeToolCall(RUN, CALL)).toEqual({ kind: 'ok' });
    expect(limits.loop.beforeToolCall(RUN, CALL)).toEqual({ kind: 'repeated_call' });
    expect(limits.loop.beforeToolCall(RUN, CALL)).toEqual({ kind: 'repeated_call' });
    expect(limits.loop.beforeToolCall(RUN, CALL)).toEqual({ kind: 'loop_detected' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(reached()).toBe(3);
  });

  it('a different call resets the identical count', () => {
    begin({ maxSteps: 100 });
    for (let i = 0; i < 10; i += 1) {
      expect(
        limits.loop.beforeToolCall(RUN, { ...CALL, argsDigest: String(i).repeat(64) }),
      ).toEqual({ kind: 'ok' });
    }
  });

  it('L09 AC 29: wall time spent in waiting_approval does not count toward the wall-time limit', () => {
    begin({ maxSteps: 100, maxRunMinutes: 10 });
    limits.loop.enterRunning(RUN);
    t.clock.advance(6 * MIN);
    limits.loop.leaveRunning(RUN);
    // Waiting for an approval for an hour.
    t.clock.advance(60 * MIN);
    limits.loop.enterRunning(RUN);
    expect(limits.loop.step(RUN)).toEqual({ kind: 'ok' });
    expect(limits.loop.runningMs(RUN)).toBe(6 * MIN);
    expect(limits.loop.waitedMs(RUN)).toBe(60 * MIN);
    t.clock.advance(4 * MIN);
    expect(limits.loop.step(RUN)).toEqual({ kind: 'approval', limit: 'wall_time' });
    limits.loop.continued(RUN, 'wall_time');
    expect(limits.loop.step(RUN)).toEqual({ kind: 'ok' });
  });

  it('an unattended run is capped by the unattended wall time', () => {
    begin({ maxSteps: 100, maxRunMinutes: 600, unattended: true });
    limits.loop.enterRunning(RUN);
    t.clock.advance(TEST_LIMITS.unattendedWallMinutes * MIN);
    expect(limits.loop.step(RUN)).toEqual({ kind: 'approval', limit: 'wall_time' });
  });

  it('the step limit asks, and continue grants the same number again', () => {
    begin();
    for (let i = 0; i < 3; i += 1) expect(limits.loop.step(RUN)).toEqual({ kind: 'ok' });
    expect(limits.loop.step(RUN)).toEqual({ kind: 'approval', limit: 'steps' });
    limits.loop.continued(RUN, 'steps');
    for (let i = 0; i < 3; i += 1) expect(limits.loop.step(RUN)).toEqual({ kind: 'ok' });
    expect(limits.loop.step(RUN)).toEqual({ kind: 'approval', limit: 'steps' });
  });

  it('consecutive failures ask; a success resets the count', () => {
    begin({ maxSteps: 100 });
    for (let i = 0; i < TEST_LIMITS.consecutiveFailures - 1; i += 1) {
      expect(limits.loop.afterToolCall(RUN, false)).toEqual({ kind: 'ok' });
    }
    expect(limits.loop.afterToolCall(RUN, true)).toEqual({ kind: 'ok' });
    for (let i = 0; i < TEST_LIMITS.consecutiveFailures - 1; i += 1)
      limits.loop.afterToolCall(RUN, false);
    expect(limits.loop.afterToolCall(RUN, false)).toEqual({
      kind: 'approval',
      limit: 'consecutive_failures',
    });
  });

  it('adv-m3 guardrails #16: a run that was never begun takes no step and no call', () => {
    expect(() => limits.loop.step('run_unbegun')).toThrow(/not begun/);
    expect(() => limits.loop.beforeToolCall('run_unbegun', CALL)).toThrow(/not begun/);
    expect(() => limits.loop.afterToolCall('run_unbegun', false)).toThrow(/not begun/);
  });

  it('a resumed run is seeded with its persisted steps', () => {
    begin({ maxSteps: 3, steps: 3 });
    expect(limits.loop.step(RUN)).toEqual({ kind: 'approval', limit: 'steps' });
  });
});

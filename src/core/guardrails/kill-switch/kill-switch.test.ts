import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEventStore } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { isKodaError } from '../../kernel';
import { DEVICE, TEST_LIMITS, fakeVault } from '../approvals/testing';
import { createKillSwitchHost } from './host';
import { createKillSwitch, type KillSwitchService } from './service';
import {
  fakeApprovalCanceller,
  fakeBridge,
  fakeCovered,
  fakeInFlight,
  fakePauser,
  fakeSandboxStates,
} from './testing';

let t: MigratedTestDb;
let vault: ReturnType<typeof fakeVault>;
let covered: ReturnType<typeof fakeCovered>;
let runs: ReturnType<typeof fakePauser>;
let approvals: ReturnType<typeof fakeApprovalCanceller>;
let inFlight: ReturnType<typeof fakeInFlight>;
let order: string[];
let kill: KillSwitchService;

function build(): KillSwitchService {
  return createKillSwitch(killDeps());
}

function killDeps(): Parameters<typeof createKillSwitch>[0] {
  return {
    db: t.db,
    feed: t.feed,
    events: createEventStore({ db: t.db, clock: t.clock, ids: t.ids }),
    clock: t.clock,
    logger: t.logger,
    covered,
    vault,
    runs: {
      pauseAll(tx) {
        order.push('pause');
        runs.pauseAll(tx);
      },
    },
    approvals: {
      cancel(scope, reason, tx) {
        order.push('cancel');
        return approvals.cancel(scope, reason, tx);
      },
    },
    inFlight: {
      abortAll() {
        order.push('abort');
        inFlight.abortAll();
      },
    },
    sandbox: fakeSandboxStates(),
    integrity: undefined,
    limits: () => TEST_LIMITS,
  };
}

beforeEach(() => {
  t = migratedTestDb();
  vault = fakeVault(true);
  covered = fakeCovered(() => vault.state.unlocked);
  runs = fakePauser();
  approvals = fakeApprovalCanceller();
  inFlight = fakeInFlight();
  order = [];
  kill = build();
});
afterEach(() => t.close());

const stored = () =>
  t.db.conn
    .prepare('select kill_engaged, engaged_by, mac from guardrail_state where id = 1')
    .get() as {
    kill_engaged: number;
    engaged_by: string | null;
    mac: string;
  };
const overlayRows = () =>
  t.db.conn
    .prepare("select count(*) from guardrail_narrowings where tbl = 'guardrail_state'")
    .pluck()
    .get();
const events = (name: string) =>
  t.db.conn.prepare('select count(*) from events where name = ?').pluck().get(name);

async function code(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (error) {
    return isKodaError(error) ? error.code : String(error);
  }
  return undefined;
}

describe('engage', () => {
  it('L09 AC 32 / L06 AC 35: cancels approvals, pauses every run, then aborts work in flight', async () => {
    const pending = kill.engage('local-desktop');
    // Denies at once: the flag flips before anything is awaited.
    expect(kill.isEngaged()).toBe(true);
    const out = await pending;
    expect(order).toEqual(['cancel', 'pause', 'abort']);
    expect(approvals.calls).toEqual(['kill_switch']);
    expect(out.value.killSwitch).toMatchObject({ engaged: true, engagedBy: 'local-desktop' });
    expect(stored()).toEqual({
      kill_engaged: 1,
      engaged_by: 'local-desktop',
      mac: 'mac:guardrail_state:1',
    });
    expect(overlayRows()).toBe(0);
    expect(events('guardrails.kill_engaged')).toBe(1);
  });

  it('adv-m3 guardrails #12: a failed write still aborts work in flight, and the next engage writes it', async () => {
    let fail = true;
    kill = createKillSwitch({
      ...killDeps(),
      runs: {
        pauseAll(tx) {
          if (fail) throw new Error('disk full');
          runs.pauseAll(tx);
        },
      },
    });
    await kill.engage('local-desktop');
    expect(kill.isEngaged()).toBe(true);
    expect(order).toContain('abort');
    expect(stored().kill_engaged).toBe(0);
    expect(overlayRows()).toBe(0);
    fail = false;
    await kill.engage('local-desktop');
    expect(stored()).toMatchObject({ kill_engaged: 1, engaged_by: 'local-desktop' });
    expect(runs.state.calls).toBe(1);
    expect(events('guardrails.kill_engaged')).toBe(1);
    // A restart now comes up engaged.
    expect(build().isEngaged()).toBe(true);
  });

  it('engaging twice is idempotent', async () => {
    await kill.engage('local-desktop');
    await kill.engage(DEVICE);
    expect(runs.state.calls).toBe(1);
    expect(events('guardrails.kill_engaged')).toBe(1);
  });

  it('L09 AC 32: survives a restart; release resumes nothing', async () => {
    await kill.engage('local-desktop');
    kill = build();
    expect(kill.isEngaged()).toBe(true);
    const released = await kill.release('local-desktop');
    expect(released.value.killSwitch).toEqual({ engaged: false, engagedAt: null, engagedBy: null });
    expect(kill.isEngaged()).toBe(false);
    // Nothing is resumed: no run pass runs on release.
    expect(runs.state.calls).toBe(1);
    expect(events('guardrails.kill_released')).toBe(1);
    expect(stored()).toMatchObject({ kill_engaged: 0, mac: 'mac:guardrail_state:1' });
  });

  it('L22 AC 23 (kill switch half): every subscriber hears the engagement', async () => {
    const heard: boolean[] = [];
    kill.subscribe((engaged) => heard.push(engaged));
    kill.subscribe((engaged) => heard.push(engaged));
    await kill.engage(DEVICE);
    expect(heard).toEqual([true, true]);
  });

  it('R5616: who engages it is told first and every time, also while it is engaged', async () => {
    kill.onAsked((by) => order.push(by));
    kill.onAsked(() => {
      throw new Error('a listener that fails');
    });
    await kill.engage(DEVICE);
    expect(order).toEqual([DEVICE, 'cancel', 'pause', 'abort']);
    await kill.engage(DEVICE);
    expect(order.filter((one) => one === DEVICE)).toHaveLength(2);
    expect(kill.isEngaged()).toBe(true);
  });

  it('R5616: a release that is refused in its transaction changes nothing', async () => {
    await kill.engage(DEVICE);
    const heard: boolean[] = [];
    kill.subscribe((engaged) => heard.push(engaged));
    await kill.release('local-desktop', () => false);
    expect(kill.isEngaged()).toBe(true);
    expect(stored()).toMatchObject({ kill_engaged: 1, engaged_by: DEVICE });
    expect(events('guardrails.kill_released')).toBe(0);
    expect(heard).not.toContain(false);
    await kill.release('local-desktop', () => true);
    expect(kill.isEngaged()).toBe(false);
    expect(heard).toEqual([false]);
  });
});

describe('an engage while a release is being signed (L09 §5.16, R5754)', () => {
  let signed: () => void;
  /** The next signature waits, as it waits for the vault and its anchor. */
  function hold(): void {
    const wait = new Promise<void>((resolve) => (signed = resolve));
    const { prepare } = covered;
    covered.prepare = async (changes) => {
      covered.prepare = prepare;
      const ticket = await prepare(changes);
      await wait;
      return ticket;
    };
  }

  it('L09 §5.16: it wins, with its pauses, its abort and its narrowing, and its answer stays true', async () => {
    await kill.engage('local-desktop');
    hold();
    const releasing = kill.release('local-desktop');
    await Promise.resolve();
    order = [];
    const answer = await kill.engage(DEVICE);
    expect(answer.value.killSwitch).toMatchObject({ engaged: true });
    expect(order).toEqual(['cancel', 'pause', 'abort']);
    signed();
    expect((await releasing).value.killSwitch).toMatchObject({ engaged: true, engagedBy: DEVICE });
    expect(kill.isEngaged()).toBe(true);
    expect(stored()).toMatchObject({ kill_engaged: 1, engaged_by: DEVICE });
    expect(events('guardrails.kill_released')).toBe(0);
    kill = build();
    expect(kill.isEngaged()).toBe(true);
  });

  it('L09 §5.16: it wins although its write fails, and nobody hears that the switch is off', async () => {
    await kill.engage('local-desktop');
    hold();
    const heard: boolean[] = [];
    kill.subscribe((engaged) => heard.push(engaged));
    const releasing = kill.release('local-desktop');
    await Promise.resolve();
    const { pauseAll } = runs;
    runs.pauseAll = () => {
      throw new Error('the disk is full');
    };
    await kill.engage(DEVICE);
    runs.pauseAll = pauseAll;
    signed();
    await releasing;
    expect(kill.isEngaged()).toBe(true);
    expect(stored().kill_engaged).toBe(1);
    expect(inFlight.state.aborts).toBe(2);
    expect(heard).not.toContain(false);
  });

  it('L09 §5.16: a release that is asked after it releases, and the one before it does not', async () => {
    await kill.engage('local-desktop');
    hold();
    const first = kill.release('local-desktop');
    await Promise.resolve();
    await kill.engage(DEVICE);
    const second = kill.release('local-desktop');
    signed();
    await Promise.all([first, second]);
    expect(kill.isEngaged()).toBe(false);
    expect(stored().kill_engaged).toBe(0);
    expect(overlayRows()).toBe(0);
  });

  it('two releases at the same time release it, and an engage after them pauses again', async () => {
    await kill.engage('local-desktop');
    hold();
    const both = [kill.release('local-desktop'), kill.release('local-desktop')];
    signed();
    for (const { value } of await Promise.all(both)) expect(value.killSwitch.engaged).toBe(false);
    expect(kill.isEngaged()).toBe(false);
    await kill.engage(DEVICE);
    expect(kill.isEngaged()).toBe(true);
    expect(runs.state.calls).toBe(2);
    expect(stored()).toMatchObject({ kill_engaged: 1, engaged_by: DEVICE });
  });
});

describe('locked vault', () => {
  it('L09 AC 67: engaging while locked writes a narrowing and no covered row, and denies at once', async () => {
    vault.state.unlocked = false;
    await kill.engage('local-desktop');
    expect(kill.isEngaged()).toBe(true);
    expect(overlayRows()).toBe(1);
    expect(stored().kill_engaged).toBe(0);
    expect(covered.signed).toEqual([]);
    expect(kill.state().killSwitch).toMatchObject({ engaged: true, engagedBy: 'local-desktop' });
  });

  it('L09 AC 67: still engaged after a restart before unlock; release while locked fails vault.locked', async () => {
    vault.state.unlocked = false;
    await kill.engage('local-desktop');
    kill = build();
    expect(kill.isEngaged()).toBe(true);
    await expect(code(kill.release('local-desktop'))).resolves.toBe('vault.locked');
    expect(kill.isEngaged()).toBe(true);
  });

  it('L09 AC 67: after unlock the engagement is signed and the overlay cleared', async () => {
    vault.state.unlocked = false;
    await kill.engage('local-desktop');
    vault.state.unlocked = true;
    await kill.onVaultUnlocked();
    expect(stored()).toEqual({
      kill_engaged: 1,
      engaged_by: 'local-desktop',
      mac: 'mac:guardrail_state:1',
    });
    expect(overlayRows()).toBe(0);
    expect(kill.isEngaged()).toBe(true);
  });
});

describe('state', () => {
  it('L09 AC 69 (shape): the integrity block has exactly reviewPending, resets and anchorUnconfirmed', () => {
    const state = kill.state();
    expect(Object.keys(state.integrity).sort()).toEqual([
      'anchorUnconfirmed',
      'resets',
      'reviewPending',
    ]);
    expect(state.limits).toEqual(TEST_LIMITS);
    expect(state.killSwitch.engaged).toBe(false);
  });
});

describe('host', () => {
  it('L09 AC 32: the global shortcut and the tray item engage as local-desktop; the tray hears it', async () => {
    const bridge = fakeBridge();
    const host = createKillSwitchHost({
      killSwitch: kill,
      bridge,
      logger: t.logger,
      activity: () => ({
        runningRuns: 0,
        waitingRuns: 0,
        queuedRuns: 0,
        heldRuns: 0,
        activeTerminals: 0,
        activeComputerUse: false,
        keepAwake: false,
      }),
    });
    expect(host.handle({ type: 'network.changed', online: true })).toBe(false);
    expect(host.handle({ type: 'shortcut.fired', id: 'kill-switch' })).toBe(true);
    expect(kill.isEngaged()).toBe(true);
    await new Promise((resolve) => setImmediate(resolve));
    expect(stored().engaged_by).toBe('local-desktop');
    expect(bridge.calls.some((c) => c.method === 'tray.setState')).toBe(true);
    expect(host.handle({ type: 'tray.action', action: 'engage-kill-switch' })).toBe(true);
    host.stop();
  });
});

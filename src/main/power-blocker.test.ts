import { EventEmitter } from 'node:events';
import type { Activity, MainToCoreMessage } from '@koda/contracts/host-bridge';
import type { PowerSaveBlocker } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CoreSupervisor } from './core-supervisor';
import { electronHost } from './electron-host';
import { READY, recordingUi } from './fake-core.test-support';
import { mainStrings } from './strings';

const os = vi.hoisted(() => ({
  start: vi.fn<PowerSaveBlocker['start']>(),
  stop: vi.fn<PowerSaveBlocker['stop']>(),
  fork: vi.fn(),
}));
vi.mock('electron', () => ({
  powerSaveBlocker: os,
  utilityProcess: { fork: os.fork },
  MessageChannelMain: class {},
}));

beforeEach(() => {
  vi.useFakeTimers();
  os.start.mockReturnValue(0);
  os.stop.mockReturnValue(true);
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

function setup() {
  const child = Object.assign(new EventEmitter(), {
    postMessage(message: MainToCoreMessage) {
      if (message.type === 'call' && message.method === 'ping') {
        child.emit('message', {
          type: 'reply',
          id: message.id,
          ok: true,
          result: { state: 'ready', eventLoopLagMs: 0 },
        });
      }
    },
  });
  os.fork.mockReturnValue(child);
  const supervisor = new CoreSupervisor({
    dataDir: 'test',
    appVersion: 'test',
    host: electronHost(),
    strings: mainStrings('en'),
    ui: recordingUi().ui,
    log: vi.fn(),
  });
  supervisor.start();
  child.emit('message', READY);
  const activity = (runs: number, extra: Partial<Activity> = {}) => {
    child.emit('message', {
      type: 'activity',
      activity: {
        runningRuns: runs,
        waitingRuns: 0,
        queuedRuns: 0,
        heldRuns: 0,
        activeTerminals: 0,
        activeComputerUse: false,
        keepAwake: runs > 0,
        ...extra,
      } satisfies Activity,
    });
  };
  return { activity, child, supervisor };
}

describe('L01 AC 9: main follows the Core activity signal', () => {
  it('blocks app suspension once, from the first running run until 30 seconds after the last', () => {
    const { activity } = setup();
    activity(0, { waitingRuns: 1, queuedRuns: 1, heldRuns: 1 });
    expect(os.start).not.toHaveBeenCalled();
    activity(1);
    activity(2);
    activity(1);
    expect(os.start).toHaveBeenCalledExactlyOnceWith('prevent-app-suspension');
    activity(0);
    vi.advanceTimersByTime(20_000);
    activity(0, { waitingRuns: 1 });
    vi.advanceTimersByTime(9_999);
    expect(os.stop).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(os.stop).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('blocks without a run while the person wants the computer awake', () => {
    const { activity } = setup();
    activity(0, { keepAwake: true });
    vi.advanceTimersByTime(3_600_000);
    activity(1);
    activity(0, { keepAwake: true });
    vi.advanceTimersByTime(3_600_000);
    expect(os.start).toHaveBeenCalledExactlyOnceWith('prevent-app-suspension');
    expect(os.stop).not.toHaveBeenCalled();
  });

  it('cancels a pending release when activity returns, including non-run work', () => {
    os.start.mockReturnValueOnce(41).mockReturnValueOnce(42);
    const { activity } = setup();
    activity(1);
    activity(0);
    vi.advanceTimersByTime(29_999);
    activity(0, { activeComputerUse: true, keepAwake: true });
    vi.advanceTimersByTime(30_000);
    expect(os.start).toHaveBeenCalledTimes(1);
    expect(os.stop).not.toHaveBeenCalled();
    activity(0);
    vi.advanceTimersByTime(30_000);
    expect(os.stop).toHaveBeenCalledExactlyOnceWith(41);
    activity(1);
    expect(os.start).toHaveBeenCalledTimes(2);
  });

  it('L24 AC 27: blocks while the remote server listens with keep awake on, and not with it off', () => {
    const { activity } = setup();
    activity(0, { remoteListening: true });
    expect(os.start).not.toHaveBeenCalled();
    activity(0, { remoteListening: true, keepAwake: true });
    expect(os.start).toHaveBeenCalledExactlyOnceWith('prevent-app-suspension');
    vi.advanceTimersByTime(3_600_000);
    expect(os.stop).not.toHaveBeenCalled();
    activity(0);
    vi.advanceTimersByTime(30_000);
    expect(os.stop).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('keeps supervising the Core when a native call fails and retries on fresh activity', () => {
    const { activity, supervisor, child } = setup();
    child.emit('message', { type: 'activity', activity: { keepAwake: true } });
    expect(os.start).not.toHaveBeenCalled();
    os.start.mockImplementationOnce(() => {
      throw new Error('unavailable');
    });
    activity(1);
    activity(2);
    expect(os.start).toHaveBeenCalledTimes(2);
    os.stop.mockImplementationOnce(() => {
      throw new Error('unavailable');
    });
    activity(0);
    vi.advanceTimersByTime(30_000);
    activity(0, { waitingRuns: 1 });
    vi.advanceTimersByTime(30_000);
    expect(os.stop).toHaveBeenCalledTimes(2);
    expect(os.stop).toHaveBeenLastCalledWith(0);
    expect(supervisor.state).toBe('running');
  });

  it('releases on Core exit and ignores late activity from that process', async () => {
    const { activity, supervisor, child } = setup();
    activity(1);
    activity(0);
    const stopped = supervisor.stop();
    child.emit('exit', 0);
    await stopped;
    expect(os.stop).toHaveBeenCalledExactlyOnceWith(0);
    expect(supervisor.activity).toBeUndefined();
    activity(1);
    vi.advanceTimersByTime(30_000);
    expect(os.start).toHaveBeenCalledTimes(1);
    expect(os.stop).toHaveBeenCalledTimes(1);
  });
});

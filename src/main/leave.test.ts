import { describe, expect, it, vi } from 'vitest';
import { FakeMainClock } from './fake-core.test-support';
import { createLeave } from './leave';

function rig(at: { ready?: boolean; broken?: boolean; stays?: boolean; asks?: boolean } = {}) {
  const did: string[] = [];
  const clock = new FakeMainClock();
  const say = (text: string) => void did.push(text);
  let finishCore: () => void = () => undefined;
  const leave = createLeave({
    clock,
    flushAnswers: (urgent) => Promise.resolve(urgent || !at.stays),
    stopCore: vi.fn((reason: string) => {
      say(`core ${reason}`);
      return at.asks ? new Promise<void>((resolve) => (finishCore = resolve)) : Promise.resolve();
    }),
    stopReports: () => Promise.resolve(),
    updates: {
      prepareInstall: () => (say('prepare'), Promise.resolve(!at.broken)),
      beforeQuit: () => Promise.resolve(at.ready === true && !at.broken),
      launch: (restart) => Promise.resolve(say(restart ? 'install and start' : 'install')),
      stop: () => Promise.resolve(say('stop looking')),
    },
    leaving: () => say('leaving'),
    quit: () => say('quit'),
    startAgain: () => say('start again'),
  });
  return { leave, did, clock, finishCore: () => finishCore() };
}

describe('the end of the app', () => {
  it('L01 AC 8: an update stops the Core first, then goes in and starts the app again', async () => {
    const { leave, did, clock } = rig();
    await leave('update', 15_000);
    expect(did).toEqual(['prepare', 'core update', 'leaving', 'install and start']);
    // An installer that did not start: Koda ends all the same.
    clock.advance(10_000);
    expect(did.at(-1)).toBe('quit');
  });

  it('L01 AC 8: an update that cannot go in, or a person who stays, stops nothing', async () => {
    const broken = rig({ broken: true });
    await broken.leave('update', 15_000);
    expect(broken.did).toEqual(['prepare']);
    expect(broken.leave.running).toBe(false);
    const stays = rig({ stays: true });
    await stays.leave('update', 15_000);
    // Not even the new program is in its place: the person can press "Restart to update" again.
    expect(stays.did).toEqual([]);
    expect(stays.leave.running).toBe(false);
  });

  it('L01 §5.5: what is ready goes in at a quit, and does not start the app', async () => {
    const { leave, did } = rig({ ready: true });
    await leave('quit', 15_000);
    expect(did).toEqual(['core quit', 'leaving', 'install']);
    const nothing = rig();
    await nothing.leave('quit', 15_000);
    expect(nothing.did).toEqual(['core quit', 'stop looking', 'quit']);
  });

  it('L01 §5.5: at the shutdown of the system nothing is installed', async () => {
    const { leave, did } = rig({ ready: true });
    await leave('os-shutdown', 5_000);
    expect(did).toEqual(['core os-shutdown', 'stop looking', 'quit']);
    // It comes while a quit with an update waits for the Core.
    const late = rig({ ready: true, asks: true });
    const quit = late.leave('quit', 15_000);
    await vi.waitFor(() => expect(late.did).toEqual(['core quit']));
    void late.leave('os-shutdown', 5_000);
    late.finishCore();
    await quit;
    expect(late.did).not.toContain('install');
    expect(late.did).toContain('quit');
  });

  it('L01 §5.5: a restart ends the Core as a quit does, installs nothing, and starts Koda', async () => {
    const { leave, did } = rig({ ready: true });
    await leave('restart', 15_000);
    expect(did).toEqual(['core quit', 'stop looking', 'start again', 'quit']);
    const stays = rig({ stays: true });
    await stays.leave('restart', 15_000);
    expect(stays.did).toEqual([]);
    // A system that shuts down meanwhile gets no new Koda.
    const late = rig({ asks: true });
    const restart = late.leave('restart', 15_000);
    await vi.waitFor(() => expect(late.did).toContain('core quit'));
    void late.leave('os-shutdown', 5_000);
    late.finishCore();
    await restart;
    expect(late.did).not.toContain('start again');
  });
});

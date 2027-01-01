import { describe, expect, it } from 'vitest';
import type { Activity } from '@koda/contracts/host-bridge';
import { createBridgeHandlers, type HostApi } from '../bridge-handlers';
import { FakeMainClock } from '../fake-core.test-support';
import { mainStrings } from '../strings';
import { createTray, type TrayItem, type TrayView } from './tray';

const idle: Activity = {
  ...{ runningRuns: 0, waitingRuns: 0, queuedRuns: 0, heldRuns: 0 },
  ...{ activeTerminals: 0, activeComputerUse: false, keepAwake: false },
};

function rig(locale = 'en') {
  const drawn: TrayView[] = [];
  const done: string[] = [];
  const strings = mainStrings(locale);
  const tray = createTray({
    strings,
    surface: { draw: (view) => void drawn.push(view) },
    actions: {
      open: (route) => void done.push(`open ${route ?? 'as it was'}`),
      pause: () => void done.push('pause'),
      quit: () => void done.push('quit'),
    },
  });
  const call = createBridgeHandlers({
    ...{ strings, clock: new FakeMainClock(), host: {} as HostApi },
    tray: () => tray,
  });
  const labels = () =>
    (drawn.at(-1)?.items ?? []).map((item) => ('label' in item ? item.label : '-'));
  return {
    ...{ tray, drawn, done, labels },
    set: (activity: Partial<Activity>, killSwitchEngaged = false) =>
      call('tray.setState', { activity: { ...idle, ...activity }, killSwitchEngaged }),
    press(label: string) {
      const item = drawn
        .at(-1)
        ?.items.find(
          (one): one is Extract<TrayItem, { label: string }> =>
            'label' in one && one.label === label,
        );
      if (!item?.run) throw new Error(`nothing to press at ${label}`);
      item.run();
    },
  };
}

describe('the tray (L01 §5.5)', () => {
  it('offers only what main can do itself until a Core says how it is, and after it is gone', async () => {
    const { tray, labels, set, drawn } = rig();
    const alone = ['Open Koda', '-', 'Quit Koda'];
    expect(labels()).toEqual(alone);
    await set({ runningRuns: 1 });
    expect(labels()).toContain('Pause every agent');
    tray.coreGone();
    expect(labels()).toEqual(alone);
    expect(drawn.at(-1)).toMatchObject({ look: 'normal', tooltip: 'Koda' });
  });

  it('says how much works and what waits, with the runs on hosts, and leads to both', async () => {
    const { labels, set, press, done, drawn } = rig();
    expect(await set({})).toEqual({ ok: true });
    expect(labels()).toEqual([
      ...['No agent is working', '-', 'Open Koda', 'Pause every agent', '-', 'Quit Koda'],
    ]);
    await set({ runningRuns: 1, hostRuns: 2, waitingRuns: 1 });
    expect(labels().slice(0, 2)).toEqual(['3 runs in progress', '1 run waits for you']);
    expect(drawn.at(-1)?.tooltip).toBe('Koda\n3 runs in progress');
    press('1 run waits for you');
    press('Open Koda');
    press('Quit Koda');
    expect(done).toEqual(['open /inbox', 'open as it was', 'quit']);
    // It only says something.
    expect(() => press('3 runs in progress')).toThrow('nothing to press');
  });

  it('L09 §5.16: engages the kill switch, and does not let it go', async () => {
    const { labels, set, press, done, drawn } = rig();
    await set({ runningRuns: 1 });
    press('Pause every agent');
    expect(done).toEqual(['pause']);
    await set({}, true);
    expect(drawn.at(-1)?.look).toBe('paused');
    expect(labels()).toEqual([
      ...['Kill switch on: every agent is paused', '-', 'Open Koda', '-', 'Quit Koda'],
    ]);
  });

  it('L23 §5.7: shows that an agent controls the computer, before everything else', async () => {
    const { labels, set, drawn } = rig('pt-BR');
    await set({ runningRuns: 1, activeComputerUse: true });
    expect(drawn.at(-1)?.look).toBe('controlling');
    expect(labels().slice(0, 2)).toEqual([
      'Um agente controla este computador',
      '1 execução em andamento',
    ]);
    await set({ activeComputerUse: true }, true);
    expect(drawn.at(-1)?.look).toBe('controlling');
    await set({});
    expect(drawn.at(-1)?.look).toBe('normal');
  });
});

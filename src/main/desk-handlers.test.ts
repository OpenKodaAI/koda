import { expect, it } from 'vitest';
import { createBridgeHandlers, type HostApi } from './bridge-handlers';
import { createDeskHandlers } from './desk-handlers';
import { FakeMainClock } from './fake-core.test-support';
import { createBadge } from './notify/badge';
import { createNotifier } from './notify/notifier';
import { createWakeTimers } from './power/wake';
import { mainStrings } from './strings';

it('L01 AC 28: main answers the calls for notifications, the badge, idle time and wake timers', async () => {
  const clock = new FakeMainClock();
  const strings = mainStrings('en');
  const counts: number[] = [];
  const closed: string[] = [];
  const loginItem = { openAtLogin: false };
  const call = createBridgeHandlers({
    clock,
    strings,
    host: {
      // `launchAtLogin` is already off.
      removeLoginItem: () => ({ ok: !loginItem.openAtLogin, method: 'login-item' }),
    } as Partial<HostApi> as HostApi,
    desk: createDeskHandlers({
      notifier: createNotifier({
        clock,
        strings,
        surface: {
          supported: () => true,
          create: (options, on) => ({ show: on.show, close: () => closed.push(options.title) }),
        },
        open: () => undefined,
        clicked: () => undefined,
      }),
      badge: createBadge({
        platform: 'darwin',
        setCount: (count) => counts.push(count) > 0,
        setOverlay: () => undefined,
      }),
      wakes: createWakeTimers({
        platform: 'linux',
        systemRoot: '',
        run: () => Promise.reject(new Error('nothing runs on Linux')),
        withFile: () => Promise.reject(new Error('nothing is written on Linux')),
      }),
      idleSeconds: () => 12,
    }),
  });
  const notice = {
    id: 'inb_1',
    titleKey: 'inbox.run_finished',
    titleParams: { agent: 'Ada' },
    href: '/inbox',
    silent: true,
  };
  expect(await call('os.idleTime', {})).toEqual({ seconds: 12 });
  expect(await call('os.setBadge', { count: 4 })).toEqual({ ok: true });
  expect(await call('notify.show', notice)).toEqual({ ok: true });
  expect(await call('notify.withdraw', { id: 'inb_1' })).toEqual({ ok: true });
  expect(await call('power.scheduleWake', { at: '2030-01-01T00:00:00.000Z' })).toMatchObject({
    reason: 'unsupported',
  });
  expect(await call('power.cancelWake', {})).toEqual({ ok: true });
  expect(await call('power.cancelAllWakes', {})).toEqual({ ok: true, removed: 0 });
  expect(await call('loginItem.remove', {})).toEqual({ ok: true, method: 'login-item' });
  expect(counts).toEqual([4]);
  expect(closed).toEqual(['Ada finished']);
});

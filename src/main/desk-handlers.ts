import type { BridgeParams, BridgeResult, CoreToMainMethod } from '@koda/contracts/host-bridge';
import type { createBadge } from './notify/badge';
import type { createNotifier } from './notify/notifier';
import type { createWakeTimers } from './power/wake';

type DeskMethod = Extract<
  CoreToMainMethod,
  | 'os.idleTime'
  | 'os.setBadge'
  | 'notify.show'
  | 'notify.withdraw'
  | 'power.scheduleWake'
  | 'power.cancelWake'
  | 'power.cancelAllWakes'
>;

export type DeskHandlers = {
  [M in DeskMethod]: (params: BridgeParams<M>) => Promise<BridgeResult<M>>;
};

/** Main's answers for notifications, the badge, idle time and wake timers (L01 §3.6). */
export function createDeskHandlers(desk: {
  notifier: ReturnType<typeof createNotifier>;
  badge: ReturnType<typeof createBadge>;
  wakes: ReturnType<typeof createWakeTimers>;
  idleSeconds(): number;
}): DeskHandlers {
  const { notifier, badge, wakes } = desk;
  return {
    'os.idleTime': () => Promise.resolve({ seconds: Math.max(0, desk.idleSeconds()) }),
    'os.setBadge'({ count }) {
      badge.set(count);
      return Promise.resolve({ ok: true });
    },
    async 'notify.show'(notice) {
      await notifier.show(notice);
      return { ok: true };
    },
    'notify.withdraw'({ id }) {
      notifier.withdraw(id);
      return Promise.resolve({ ok: true });
    },
    'power.scheduleWake': ({ at }) => wakes.schedule(at),
    'power.cancelWake': () => wakes.cancel(),
    'power.cancelAllWakes': () => wakes.cancelAll(),
  };
}

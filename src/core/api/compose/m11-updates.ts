import type { Activity, MainToCoreMessage } from '@koda/contracts/host-bridge';
import { createUpdates, noUpdater } from '../../updates';
import { buildInfo } from './m11-build';
import type { Kernel } from './types';

/** `updates.*` over the updater of main, and `app.started` (L29 §3). */
export function buildUpdates(k: Kernel, activity: () => Activity) {
  const { version, updateMode } = buildInfo(k);
  const off = updateMode === 'off' || !k.ports.hostBridge;
  const updates = createUpdates({
    ...{ clock: k.clock, activity },
    bridge: k.ports.hostBridge ?? noUpdater,
    initial: off ? { state: 'off', reason: 'dev-build' } : { state: 'idle', mode: updateMode },
    bus: k.domainBus,
    changeSeq: () => k.feed.head(),
  });
  return {
    services: updates.services,
    /** Once in each life of a Core, when whoever listens is there. */
    start(): void {
      const { previousVersion } = k.facts;
      const known = previousVersion ? { previousVersion } : {};
      k.domainBus.emit('app.started', { version, ...known });
    },
    stop: updates.close,
    hostMessage(message: MainToCoreMessage): boolean {
      if (message.type !== 'update.state') return false;
      updates.heard(message.update);
      return true;
    },
  };
}

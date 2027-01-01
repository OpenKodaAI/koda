import type { Activity, MainToCoreMessage } from '@koda/contracts/host-bridge';
import type { Logger } from '../../kernel';
import type { KillSwitchBridge } from './ports';
import type { KillSwitchService } from './service';

/**
 * The OS surfaces of the kill switch (L09 §5.16): the global shortcut (catalogue id
 * `kill-switch`; the settings hold its keys, L26 §5.4) and the tray item. Both engage as `local-desktop` without the vault
 * (AC 67): engaging is a narrowing. The tray is told the new state after every change.
 */

export const KILL_SWITCH_SHORTCUT_ID = 'kill-switch';

export interface KillSwitchHost {
  /** Main → Core messages; returns true when the message was the kill switch's. */
  handle(message: MainToCoreMessage): boolean;
  stop(): void;
}

export function createKillSwitchHost(deps: {
  killSwitch: KillSwitchService;
  bridge: KillSwitchBridge;
  logger: Logger;
  /** The tray's activity counts (status module); absent → the tray is not updated from here. */
  activity: (() => Activity) | undefined;
}): KillSwitchHost {
  const engage = () => {
    deps.killSwitch.engage('local-desktop').catch((error: unknown) => {
      deps.logger.error('kill switch engage failed', { error });
    });
  };
  const syncTray = (engaged: boolean) => {
    const activity = deps.activity?.();
    if (!activity) return;
    deps.bridge
      .call('tray.setState', { activity, killSwitchEngaged: engaged })
      .catch((error: unknown) => deps.logger.warn('tray update failed', { error }));
  };
  const unsubscribe = deps.killSwitch.subscribe(syncTray);

  return {
    handle(message) {
      if (message.type === 'shortcut.fired' && message.id === KILL_SWITCH_SHORTCUT_ID) {
        engage();
        return true;
      }
      if (message.type === 'tray.action') {
        engage();
        return true;
      }
      return false;
    },
    stop: () => {
      unsubscribe();
    },
  };
}

import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BridgeParams } from '@koda/contracts/host-bridge';

/** In the data folder: the person was told once that Koda goes on without a window (L01 §5.5). */
export const TOLD_FILE = 'background-told';

/** Koda works without a window: after a start at login, or because something keeps it alive. */
export interface Background {
  /** Then the end of a window that is not the app's decides nothing. */
  readonly active: boolean;
  /** The person asked for it. */
  chosen(): void;
  /** The last window closed and Koda stays. The first time it says so. */
  stayed(): Promise<void>;
  /** A window of the app is open again. */
  left(): void;
}

export function createBackground(deps: {
  dataDir: string;
  /** Rejects when the system shows no notifications. */
  show(notice: BridgeParams<'notify.show'>): Promise<void>;
  log(message: string): void;
}): Background {
  const file = join(deps.dataDir, TOLD_FILE);
  let active = false;
  let telling = false;
  return {
    get active() {
      return active;
    },
    chosen() {
      active = true;
    },
    async stayed() {
      active = true;
      if (telling || existsSync(file)) return;
      telling = true;
      try {
        await deps.show({
          id: 'still-running',
          titleKey: 'shell.stillRunning.title',
          bodyKey: 'shell.stillRunning.detail',
          href: '/home',
          silent: true,
        });
        writeFileSync(file, '', { mode: 0o600 });
      } catch {
        // Nobody saw it: the next time tries again.
        deps.log('could not say that Koda goes on in the background');
      } finally {
        telling = false;
      }
    },
    left() {
      active = false;
    },
  };
}

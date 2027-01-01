import type { Clock } from '../../kernel';
import { createPermissionTest } from '../desktop/permissions';
import type { DesktopPlatform } from '../session';
import { createDeskHost } from './host';
import { createDeskWatch } from './person';
import type { DeskPipe } from './pipe';

export type { DeskPipe } from './pipe';

/** The screen of a host (L23 §5.11). The sign there has a Stop of its own, so no hotkey is asked. */
export function createDeskPlatform(deps: {
  clock: Clock;
  /** `process.platform` of the host. */
  platform: 'linux' | 'darwin' | 'win32';
  open(): Promise<DeskPipe>;
  locale(): string;
  /** Whether somebody is logged in at a screen that has a driver of Koda. */
  screen(): boolean;
}): DesktopPlatform & { close(): void } {
  const mac = deps.platform === 'darwin';
  const host = createDeskHost({ ...deps, asksPerson: mac });
  const permissions = createPermissionTest(host);
  /** The questions of macOS that this Core has put on the screen. One of each is enough. */
  const asked = new Set<string>();
  return {
    platform: deps.platform,
    support: () => (deps.screen() ? 'native' : 'unavailable'),
    known: () => true,
    backend: () => 'koda-desk',
    hotkeyRegistered: () => true,
    async permissions({ test }) {
      // An agent works there, and a test would move its pointer (R5208).
      const now = await permissions(test && !host.shown());
      // Nobody at the desktop can give them, so the question is on the screen of the host.
      for (const kind of ['screen', 'accessibility'] as const)
        if (mac && test && now[kind] !== 'granted' && !asked.has(kind)) {
          asked.add(kind);
          await host.call('computer.requestPermission', { kind });
          break;
        }
      return now;
    },
    host,
    person: (watch) =>
      createDeskWatch({ ...watch, clock: deps.clock, activity: () => host.activity() }),
    close: () => host.close(),
  };
}

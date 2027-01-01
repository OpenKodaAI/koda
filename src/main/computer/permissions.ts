import type { BridgeResult } from '@koda/contracts/host-bridge';

type Flags = BridgeResult<'computer.permissions'>;
type Kind = 'screen' | 'accessibility';

/** What main needs of the system. */
export interface PermissionSystem {
  platform: string;
  /** `getMediaAccessStatus('screen')`. */
  screen(): string;
  accessibility(): boolean;
  /** The question of the system. It asks once for each version of an app. */
  askScreen(): Promise<unknown>;
  askAccessibility(): void;
  openSettings(url: string): Promise<void>;
}

const PANE = 'x-apple.systempreferences:com.apple.preference.security?Privacy_';
const FLAGS = new Set<string>(['granted', 'denied', 'not-determined', 'restricted']);

/** Only macOS has these two permissions (L23 §5.4). */
export function createPermissions(system: PermissionSystem) {
  const mac = system.platform === 'darwin';

  function read(): Flags {
    if (!mac) return { screen: 'unsupported', accessibility: 'unsupported' };
    const screen = system.screen();
    return {
      // An answer nobody knows is not a permission.
      screen: FLAGS.has(screen) ? (screen as Flags['screen']) : 'not-determined',
      accessibility: system.accessibility() ? 'granted' : 'denied',
    };
  }

  return {
    read,
    async request(kind: Kind): Promise<BridgeResult<'computer.requestPermission'>> {
      if (!mac) return { openedSettings: false, relaunchRequired: false };
      try {
        if (kind === 'screen') await system.askScreen();
        else system.askAccessibility();
      } catch {
        // The settings open anyway.
      }
      const pane = kind === 'screen' ? 'ScreenCapture' : 'Accessibility';
      const openedSettings = await system.openSettings(PANE + pane).then(
        () => true,
        () => false,
      );
      // macOS lets a running app see the screen only after its next start.
      return { openedSettings, relaunchRequired: kind === 'screen' };
    },
  };
}

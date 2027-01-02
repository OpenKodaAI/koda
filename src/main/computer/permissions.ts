import type { BridgeResult } from '@koda/contracts/host-bridge';

type Flags = BridgeResult<'computer.permissions'>;
type Kind = 'screen' | 'accessibility';

/** What main needs of the system. */
export interface PermissionSystem {
  platform: string;
  /** `getMediaAccessStatus('screen')`. */
  screen(): string;
  accessibility(): boolean;
  /** The guide beside the settings of macOS (`../permissions`). */
  request(kind: Kind): Promise<BridgeResult<'computer.requestPermission'>>;
}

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
    request: async (kind: Kind): Promise<BridgeResult<'computer.requestPermission'>> =>
      mac ? system.request(kind) : { openedSettings: false, relaunchRequired: false },
  };
}

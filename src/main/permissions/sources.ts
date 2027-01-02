import type { OsPermissionItem } from '@koda/contracts/permissions-bridge';
import type { OsPermission, OsPermissionState } from '@koda/contracts/views/permissions';
import type { MicrophoneAccess } from '../microphone';

/** What main reads of the system, and the questions that it can make the system ask. */
export interface PermissionSystem {
  platform: string;
  /** `getMediaAccessStatus('screen')`, as this process was told at its start. */
  screen(): string;
  /** The same of a process that starts now. Undefined without the addon. */
  screenNow: (() => Promise<boolean>) | undefined;
  accessibility(): boolean;
  microphone: MicrophoneAccess;
  /** The item of macOS for the start at login. Null where nobody can read it. */
  loginItem(): 'on' | 'off' | 'blocked' | null;
  /** Reads the names in Desktop, Documents and Downloads. macOS asks the person the first time. */
  folders(): Promise<'granted' | 'denied' | 'unknown'>;
  /** Points a socket at the local network, without sending anything. macOS asks the first time. */
  touchNetwork(): Promise<void>;
}

const KNOWN = new Set<string>(['granted', 'denied', 'not-determined', 'restricted']);

/**
 * The state of each permission that a feature of Koda needs (L26 §5.14). macOS has no question for
 * three of them; what it does not tell is `unknown` and never a guess.
 */
export function createSources(system: PermissionSystem) {
  /** Since the last look: macOS allows the screen to the next Koda. */
  let screenLater = false;
  let folders: OsPermissionState = 'unknown';

  async function screen(): Promise<OsPermissionState> {
    const now = system.screen();
    screenLater = now !== 'granted' && ((await system.screenNow?.().catch(() => false)) ?? false);
    if (screenLater) return 'needs-restart';
    // An answer nobody knows is not a permission.
    return KNOWN.has(now) ? (now as OsPermissionState) : 'not-determined';
  }

  function microphone(): OsPermissionState | undefined {
    const state = system.microphone.state();
    return state === 'unsupported' ? undefined : state;
  }

  function loginItem(): OsPermissionState | undefined {
    const item = system.loginItem();
    if (item === null) return undefined;
    return item === 'on' ? 'granted' : item === 'off' ? 'off' : 'denied';
  }

  const read: Record<
    OsPermission,
    () => OsPermissionState | undefined | Promise<OsPermissionState>
  > = {
    microphone,
    screen,
    accessibility: () => (system.accessibility() ? 'granted' : 'denied'),
    // The Core knows when the system refused one (L25 §6).
    notifications: () => 'unknown',
    files: () => folders,
    localNetwork: () => 'unknown',
    loginItem,
  };

  const KINDS: Record<string, readonly OsPermission[]> = {
    darwin: [
      ...(['microphone', 'screen', 'accessibility', 'notifications'] as const),
      ...(['files', 'localNetwork', 'loginItem'] as const),
    ],
    win32: ['microphone', 'notifications'],
  };

  const state = async (kind: OsPermission) => read[kind]();

  async function askFolders(): Promise<OsPermissionState> {
    folders = await system.folders().catch(() => 'unknown' as const);
    return folders;
  }

  return {
    kinds: KINDS[system.platform] ?? [],
    state,
    /** Whether `given` can find out. macOS tells nobody about the other ones. */
    watched: (kind: OsPermission) =>
      kind === 'screen'
        ? system.screenNow !== undefined
        : kind !== 'notifications' && kind !== 'localNetwork',
    async given(kind: OsPermission): Promise<boolean> {
      const now = await (kind === 'files' ? askFolders() : state(kind));
      return now === 'granted' || now === 'needs-restart';
    },
    async list(): Promise<OsPermissionItem[]> {
      const items = await Promise.all(
        (KINDS[system.platform] ?? []).map(async (kind) => ({ kind, state: await state(kind) })),
      );
      return items.flatMap(({ kind, state }) => (state ? [{ kind, state }] : []));
    },
    /** macOS allows the screen, and only to a Koda that starts from now on. */
    screenLater: () => screenLater,
    askFolders,
  };
}
export type Sources = ReturnType<typeof createSources>;

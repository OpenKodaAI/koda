import type { BridgeParams, BridgeResult } from '@koda/contracts/host-bridge';
import type { OsPermission, OsPermissionOutcome } from '@koda/contracts/views/permissions';
import type { Step } from './guide';
import { createSources, type PermissionSystem, type Sources } from './sources';

type Method = 'os.permissions.read' | 'os.permissions.request';
export type PermissionHandlers = {
  [M in Method]: (params: BridgeParams<M>) => Promise<BridgeResult<M>>;
};

type How = Omit<BridgeParams<'os.permissions.request'>, 'kind'>;

/** Control of this computer needs both, and the screen counts only after a restart, so it is last. */
const TOGETHER: readonly OsPermission[] = ['accessibility', 'screen'];

/** Main's answers about the permissions of the system (L26 §5.14), free of Electron. */
export function createOsPermissions(deps: {
  system: PermissionSystem;
  guide(sources: Sources): {
    start(steps: readonly Step[], still: boolean): Promise<boolean>;
  };
  /** The page of Windows for its notifications. */
  openNotifications(): Promise<boolean>;
  changed(): void;
  restart(): void;
}) {
  const { system } = deps;
  const mac = system.platform === 'darwin';
  const sources = createSources(system);
  const guide = deps.guide(sources);
  let touched = false;

  async function guided(kind: OsPermission, how: How): Promise<OsPermissionOutcome> {
    const steps: Step[] = [{ kind, stale: how.stale ?? false }];
    for (const other of TOGETHER.includes(kind) ? TOGETHER : []) {
      if (other === kind) continue;
      const state = await sources.state(other);
      if (state === 'granted' || state === 'needs-restart') continue;
      // The screen stays last.
      if (other === 'screen') steps.push({ kind: other, stale: false });
      else steps.unshift({ kind: other, stale: false });
    }
    return (await guide.start(steps, how.still ?? false)) ? 'guided' : 'unavailable';
  }

  /** The system asks at most once. Its answer comes when the person gives it. */
  function asking(question: Promise<unknown>): 'asked' {
    void question.then(deps.changed, deps.changed);
    return 'asked';
  }

  async function requestOnWindows(kind: OsPermission): Promise<OsPermissionOutcome> {
    const opened =
      kind === 'microphone'
        ? await system.microphone.openSettings()
        : kind === 'notifications' && (await deps.openNotifications());
    return opened ? 'opened' : 'unavailable';
  }

  async function request(kind: OsPermission, how: How = {}): Promise<OsPermissionOutcome> {
    if (!sources.kinds.includes(kind)) return 'unavailable';
    if (!mac) return requestOnWindows(kind);
    const state = await sources.state(kind);
    if (state === 'needs-restart') {
      deps.restart();
      return 'restarting';
    }
    if (state === 'granted' && !how.stale) return 'granted';
    if (kind === 'microphone' && state === 'not-determined') return asking(system.microphone.ask());
    if (kind === 'files' && state === 'unknown') return asking(sources.askFolders());
    if (kind === 'localNetwork' && !touched) {
      touched = true;
      return asking(system.touchNetwork());
    }
    if (state === 'off' || state === 'restricted' || state === undefined) return 'unavailable';
    return guided(kind, how);
  }

  const handlers: PermissionHandlers = {
    'os.permissions.read': async () => ({ items: await sources.list() }),
    'os.permissions.request': async ({ kind, ...how }) => ({ outcome: await request(kind, how) }),
  };

  return {
    handlers,
    /** The older call of computer use (L23 §3.2) leads to the same place. */
    async requestForComputer(kind: 'screen' | 'accessibility') {
      const outcome = await request(kind);
      return { openedSettings: outcome === 'guided', relaunchRequired: kind === 'screen' };
    },
    /** The page with the switch, after a refusal (L14 §5.5). */
    async microphoneSettings(): Promise<boolean> {
      if (!mac) return system.microphone.openSettings();
      return (await guided('microphone', {})) === 'guided';
    },
  };
}
export type OsPermissions = ReturnType<typeof createOsPermissions>;

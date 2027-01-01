import type { Display } from '@koda/contracts/computer-bridge';
import { KodaError } from '../../kernel';
import type { ComputerActor } from '../ports';
import type { DesktopPermissions, DesktopPlatform, SessionDeps } from './ports';
import { canUseScreen } from './screen';

export interface Ready {
  platform: DesktopPlatform;
  display: Display;
}

/** What has to be right before a session of the desktop has a row (L23 §5.4, §5.7). */
export function createChecks(
  deps: Pick<SessionDeps, 'db' | 'desktop' | 'desktopOn' | 'records' | 'settings'>,
) {
  const { records, settings } = deps;

  function missing(permission: keyof DesktopPermissions, stale: boolean): KodaError {
    deps.db.write((tx) =>
      records.publish(
        tx,
        'computer.permission_missing',
        'system',
        { permission, state: stale ? 'stale' : 'missing' },
        null,
      ),
    );
    return new KodaError(stale ? 'computer.permission_stale' : 'computer.permission_missing', {
      params: { permission },
    });
  }

  /** Desktop use is on, and the keys that stop it are held. */
  function allowed(platform: DesktopPlatform): void {
    if (!settings.desktopEnabled()) throw new KodaError('computer.disabled');
    if (!platform.hotkeyRegistered()) throw new KodaError('computer.hotkey_unavailable');
  }

  /** Everything that is wrong before the person is asked. */
  async function run(actor: ComputerActor): Promise<Ready> {
    const { hostId } = actor;
    const platform = hostId === null ? deps.desktop : deps.desktopOn?.(hostId);
    if (!settings.desktopEnabled()) throw new KodaError('computer.disabled');
    if (!platform || platform.support() === 'unavailable')
      throw new KodaError('computer.unsupported');
    allowed(platform);
    // This also asks a Wayland desktop again: its portal can be another one than the last time.
    const permissions = await platform.permissions({ test: true });
    if (!platform.known()) throw new KodaError('computer.driver_failed');
    if (!canUseScreen(platform)) throw new KodaError('computer.unsupported');
    for (const permission of ['screen', 'accessibility'] as const) {
      const state = permissions[permission];
      // `unsupported`: this system has no such permission.
      if (state !== 'granted' && state !== 'unsupported')
        throw missing(permission, state === 'stale');
    }
    const { displays } = await platform.host.call('computer.displays', {});
    const display = displays.find(({ primary }) => primary) ?? displays[0];
    if (!display) throw new KodaError('computer.unsupported');
    return { platform, display };
  }

  return { run, allowed };
}

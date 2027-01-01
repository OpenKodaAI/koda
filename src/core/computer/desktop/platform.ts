import type { DesktopSupport } from '@koda/contracts/views';
import type { DesktopHost } from '../ports';
import type { DesktopPlatform } from '../session';
import { createPermissionTest } from './permissions';
import type { WaylandChoice } from './wayland';

/** Wayland gives no other program the pointer, so `wayland.ts` says what there is. */
export function supportOf(
  platform: string,
  env: Readonly<Record<string, string | undefined>>,
): DesktopSupport {
  if (platform === 'darwin' || platform === 'win32') return 'native';
  if (platform !== 'linux') return 'unavailable';
  if (env['WAYLAND_DISPLAY'] || env['XDG_SESSION_TYPE'] === 'wayland') return 'wayland-no-portal';
  return env['DISPLAY'] ? 'native' : 'unavailable';
}

/** What the sessions know about this computer (L23 §5.4). */
export function createDesktopPlatform(deps: {
  platform: string;
  support: DesktopSupport;
  /** Absent: this is no Wayland session. */
  wayland?: WaylandChoice | undefined;
  host: DesktopHost;
  hotkeyRegistered(): boolean;
  /** A session has the screen. */
  controlling(): boolean;
}): DesktopPlatform {
  const permissions = createPermissionTest(deps.host);
  return {
    platform: deps.platform,
    support: () => deps.wayland?.support() ?? deps.support,
    backend: () => deps.wayland?.backend() ?? 'robotjs',
    known: () => deps.wayland?.known() ?? true,
    hotkeyRegistered: deps.hotkeyRegistered,
    host: deps.host,
    async permissions({ test: asked }) {
      // The test of the input moves the pointer, and the test of the picture puts a window on the
      // screen. While an agent works there, the last answers count (R5208).
      const test = asked && !deps.controlling();
      if (test) await deps.wayland?.refresh();
      const result = await permissions(test);
      // Wayland has no such permission, but Koda does not know yet whether it can ask for one.
      if (deps.wayland && !deps.wayland.known()) result.accessibility = 'not-determined';
      return result;
    },
  };
}

import type { DesktopHost } from '../ports';
import type { DesktopPermissions } from '../session';

const TESTS = { screen: 'capture', accessibility: 'input' } as const;

/**
 * The flags of the system and what a test says about the ones that are granted (L23 §5.4). macOS
 * keeps showing a permission that it gave to another version of the program: that one is `stale`.
 */
export function createPermissionTest(
  host: Pick<DesktopHost, 'call'>,
): (test: boolean) => Promise<DesktopPermissions> {
  /** Flags that were granted when a test failed. The status keeps saying it. */
  const stale = new Set<keyof DesktopPermissions>();
  return async (test) => {
    const flags = await host.call('computer.permissions', {});
    const result: DesktopPermissions = { ...flags };
    for (const permission of ['screen', 'accessibility'] as const) {
      if (flags[permission] !== 'granted') {
        stale.delete(permission);
        continue;
      }
      if (test) {
        const { ok, reason } = await host.call('computer.selfTest', { kind: TESTS[permission] });
        // A driver that does not start says nothing about the permission.
        if (ok || reason === 'driver_unavailable') stale.delete(permission);
        else stale.add(permission);
      }
      if (stale.has(permission)) result[permission] = 'stale';
    }
    return result;
  };
}

import { posix } from 'node:path';
import { DENIED_INSIDE_TOOLCHAIN, HOME_TOOLCHAIN, SYSTEM_TOOLCHAIN } from './profile';

/**
 * The profile of L09 §5.10 for a host without a Core of its own (L24b §5.7), as lists of its paths.
 * Its sandbox begins empty, so a place that no list has is not there at all.
 */
export function hostFence(
  scope: { read: readonly string[]; write: readonly string[]; denylist: readonly string[] },
  home: string,
): { read: string[]; write: string[]; denied: string[]; kept: string[] } {
  const below = (path: string) => posix.join(home, path);
  return {
    read: [
      // The sandbox makes its own devices.
      ...SYSTEM_TOOLCHAIN.filter((path) => path !== '/dev'),
      ...HOME_TOOLCHAIN.map(below),
      ...scope.read,
    ],
    write: [...scope.write],
    denied: [...scope.denylist, ...DENIED_INSIDE_TOOLCHAIN.map(below)],
    // Runtimes that Koda installed. Its other files stay closed with their folder.
    kept: [below('.koda/runtime')],
  };
}

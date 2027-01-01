import type { HostLinks } from './m10-hosts';
import { servesWork } from './m10-host-use';
import type { Kernel } from './types';

/** While something of Koda is on a host, a lost link to it comes back on its own (L24b §4.1). */
export function keepHosts(
  k: Pick<Kernel, 'bus' | 'clock' | 'db'>,
  { links, rows }: Pick<HostLinks, 'links' | 'rows'>,
  /** The hosts that are wanted now. It is asked again after each change of anything. */
  wanted: () => readonly string[],
) {
  const held = new Map<string, () => void>();
  let looking: (() => void) | undefined;
  let stopped = false;

  function look(): void {
    looking = undefined;
    if (stopped || !k.db.conn.open) return;
    const now = new Set(wanted());
    for (const [id, release] of held) {
      if (now.has(id)) continue;
      held.delete(id);
      release();
    }
    for (const id of now) {
      if (held.has(id) || !servesWork(rows.find(id))) continue;
      const hold = links.hold(id);
      held.set(id, () => {
        hold.release();
      });
    }
  }
  const off = k.bus.on('feed.appended', () => {
    looking ??= k.clock.setTimer(0, look);
  });
  function stop(): void {
    stopped = true;
    looking?.();
    off();
    for (const release of held.values()) release();
    held.clear();
  }
  k.bus.on('core.stopping', stop);
  return { look, stop, held: (): readonly string[] => [...held.keys()] };
}

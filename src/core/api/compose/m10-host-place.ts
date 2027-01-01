import type { createHostRows, HostDrivers, HostLink } from '../../hosts';
import type { Kernel } from './types';

/**
 * The same name can lead to another machine or account: a file of the user or a name server says
 * so, and no edit in Koda. Each connection says its home folder. When it is not the one of the last
 * probe, nothing of that probe counts, and the host is asked before any work (L24b §5.8, R5349).
 */
export function createSameHome(
  k: Pick<Kernel, 'db' | 'feed'>,
  deps: { rows: ReturnType<typeof createHostRows>; opened: HostDrivers['opened'] },
) {
  const { rows } = deps;
  return async function sameHome(link: HostLink): Promise<void> {
    const { hostId } = link;
    const driver = await deps.opened(link)?.catch(() => undefined);
    const known = rows.find(hostId)?.capabilities?.folders?.home;
    if (!driver || known === undefined || known === driver.home) return;
    k.db.write((tx) => {
      rows.update(tx, hostId, { capabilities: null, probed_at: null });
      k.feed.append(tx, [
        { topic: 'hosts', entityId: hostId, op: 'upsert' },
        { topic: 'guardrails', entityId: null, op: 'invalidate' },
      ]);
    });
  };
}

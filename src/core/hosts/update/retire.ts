import { hostChanged } from '../registry/records';
import type { CoreUpdateDeps } from './ports';

/** Ends the Core of a host that works without one again (L24b §4.3). Its data stays there. */
export function createRetirement(deps: CoreUpdateDeps, changing: Set<string>) {
  const { db, rows, links, cores, installer, logger } = deps;
  const over = new AbortController();
  const retired = (hostId: string) => {
    const row = rows.find(hostId);
    return row?.mode === 'agentless' && row.core_version !== null && !row.cleanup_pending;
  };

  async function retire(hostId: string): Promise<void> {
    const link = links.current(hostId);
    if (!link) return;
    await installer.stopCore(await deps.open(link, over.signal), over.signal);
    db.write((tx) => {
      if (!retired(hostId)) return;
      rows.update(tx, hostId, { core_state: 'none', core_version: null });
      hostChanged(deps, tx, hostId);
    });
  }

  return {
    /** The host is online. Whatever Koda left there ends now. */
    look(hostId: string): void {
      if (!retired(hostId) || changing.has(hostId)) return;
      changing.add(hostId);
      void retire(hostId)
        // Without a desktop it ends by itself after a while (§5.13).
        .catch((error: unknown) => logger.warn('Koda stays on a host', { hostId, error }))
        .finally(() => {
          changing.delete(hostId);
          cores.renew(hostId);
        });
    },
    stop: (): void => over.abort(),
  };
}

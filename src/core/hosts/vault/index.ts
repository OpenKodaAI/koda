import type { WriteTx } from '../../db';
import type { IntegrationHostLink } from '../../integrations';
import type { CoreSession } from '../link/ports';
import { createDelivery } from './deliver';
import { integrationLink } from './link';
import type { DesktopVaultDeps, VaultReport, VaultWant } from './ports';
import { createVaultRows } from './rows';

export type { DesktopVaultDeps, VaultKind, VaultReport, VaultWant } from './ports';

/** The desktop's side of the vault of a host (L24b §5.33.3). */
export function createDesktopVault(deps: DesktopVaultDeps) {
  const { db } = deps;
  const rows = createVaultRows(db);
  /** What the last `hello` of a host complained about, until it is put right. */
  const problems = new Map<string, VaultReport>();
  /** Hosts whose data folder is another one than before, until their `hello` is read. */
  const replaced = new Set<string>();
  const delivery = createDelivery(deps, rows, problems);
  const link = integrationLink(deps, rows, problems);
  /** One at a time for each host: two would send an entry twice. */
  const working = new Map<string, Promise<void>>();

  function push(hostId: string): void {
    const session = deps.cores.current(hostId);
    if (!session) return;
    const before = working.get(hostId) ?? session.ready;
    const work = before
      .catch(() => undefined)
      .then(() => (session.signal.aborted ? undefined : delivery.run(session, false)))
      .catch(() => undefined);
    working.set(hostId, work);
  }

  return {
    link: {
      ...link,
      queueDelete(tx, hostId, grantId) {
        rows.dropGrant(tx, hostId, grantId);
        tx.afterCommit(() => push(hostId));
      },
    } satisfies IntegrationHostLink,
    of: rows.of,
    problem: (hostId: string) => problems.get(hostId),
    /** What the installed templates of a host need: exactly this, and nothing else stays there. */
    want(tx: WriteTx, hostId: string, wants: readonly VaultWant[]): void {
      const named = new Set(wants.map(({ ref }) => ref));
      for (const entry of wants) rows.want(tx, hostId, entry);
      for (const { ref, kind } of rows.of(hostId))
        if (kind !== 'integration' && !named.has(ref)) rows.drop(tx, hostId, ref);
      tx.afterCommit(() => push(hostId));
    },
    push,
    /** `hello` came. True when everything there is gone or cannot be opened. */
    heard(tx: WriteTx, hostId: string, report: VaultReport): boolean {
      const bad = report !== 'ok' && report !== 'none';
      if (bad) rows.lost(tx, hostId);
      if (bad) problems.set(hostId, report);
      else if (replaced.has(hostId)) problems.set(hostId, 'orphan_deleted');
      else problems.delete(hostId);
      replaced.delete(hostId);
      return bad;
    },
    /**
     * The host has a key again, so what it lost can go there. Before that every grant made for it
     * has to be allowed again: its token may have moved on there, also when this side never heard
     * that it arrived (§5.33.3).
     */
    async repaired(hostId: string, signal: AbortSignal): Promise<void> {
      if (!problems.has(hostId)) return;
      await deps.integrations().reconnect(hostId, signal);
      problems.delete(hostId);
    },
    /** Another database is there now, so it has nothing of what this side sent. */
    lost(tx: WriteTx, hostId: string): void {
      rows.lost(tx, hostId);
      replaced.add(hostId);
    },
    /** The key of the host is a new one. What was there before is not. */
    refill: rows.lost,
    settle: (session: CoreSession) => delivery.run(session, true),
    /** At the end of "Run on its own": nothing that the host was trusted with may stay. */
    async empty(session: CoreSession): Promise<void> {
      const { hostId } = session;
      db.write((tx) => {
        for (const { ref } of rows.of(hostId)) rows.drop(tx, hostId, ref);
      });
      await delivery.deletes(session);
      problems.delete(hostId);
    },
    forget(tx: WriteTx, hostId: string): void {
      rows.forget(tx, hostId);
      problems.delete(hostId);
    },
  };
}
export type DesktopVault = ReturnType<typeof createDesktopVault>;

import { isKodaError, KodaError } from '../../kernel';
import type { CoreSession } from '../link/ports';
import type { DesktopVaultDeps, VaultReport } from './ports';
import type { VaultRows } from './rows';

/**
 * Brings the vault of a host in line with the index (L24b §5.28 step 3). Deletes go first. What a
 * host refuses for one entry is that entry's own trouble: it stays owed, and the link stays up.
 */

const PAGE = 1_000;
/** These say that the link is over, and not that an entry was refused. */
const OVER: ReadonlySet<string> = new Set(['host.offline', 'rpc.timeout', 'rpc.cancelled']);

export function createDelivery(
  deps: DesktopVaultDeps,
  rows: VaultRows,
  problems: Map<string, VaultReport>,
) {
  const { db, clock, logger } = deps;
  const refused = (hostId: string, ref: string, error: unknown) => {
    if (!isKodaError(error) || OVER.has(error.code)) throw error;
    if (error.code === 'vault.key_file_insecure') problems.set(hostId, 'key_file_insecure');
    logger.warn('a host did not take an entry of its vault', { hostId, ref, code: error.code });
  };
  const alive = ({ signal }: CoreSession) => {
    if (signal.aborted) throw new KodaError('host.offline');
  };

  async function deletes({ hostId, call }: CoreSession): Promise<void> {
    const refs = rows
      .of(hostId)
      .flatMap(({ state, ref }) => (state === 'delete_owed' ? [ref] : []))
      .slice(0, PAGE);
    if (!refs.length) return;
    try {
      await call.hostlink.vault.delete({ refs });
      db.write((tx) => rows.deleted(tx, hostId, refs));
    } catch (error) {
      refused(hostId, refs[0] ?? '', error);
    }
  }

  /** What the host really has. An entry that it lost, or never took, is owed again. */
  async function compare({ hostId, call }: CoreSession): Promise<void> {
    let listed;
    try {
      listed = (await call.hostlink.vault.list({})).entries;
    } catch (error) {
      return refused(hostId, '', error);
    }
    const there = new Map(listed.map((entry) => [entry.ref as string, entry]));
    const same = (a: readonly string[], b: readonly string[]) =>
      a.length === b.length && a.every((id) => b.includes(id));
    const mine = rows.of(hostId);
    const known = new Set(mine.map(({ ref }) => ref));
    // The host is not ours to trust, but nobody gave it more than this desktop did.
    const strays = [...there.keys()].filter((ref) => !known.has(ref)).slice(0, PAGE);
    if (strays.length) await call.hostlink.vault.delete({ refs: strays as never });
    db.write((tx) => {
      for (const { ref, state, scope } of mine) {
        const entry = there.get(ref);
        if (state === 'present' && (!entry || !same(entry.scope, scope)))
          rows.lost(tx, hostId, ref);
      }
    });
  }

  async function puts(session: CoreSession): Promise<void> {
    const { hostId, call } = session;
    for (const row of rows.of(hostId)) {
      if (row.state !== 'put_owed' || row.kind === 'integration') continue;
      const { ref, kind, scope, expiresAt } = row;
      const value = deps.valueOf({ ref, kind });
      if (value === undefined || !scope.length) continue;
      alive(session);
      try {
        await call.hostlink.vault.put({
          ...{ ref: ref as never, kind, value, scope: scope as never },
          ...(expiresAt === null ? {} : { expiresAt }),
        });
        db.write((tx) => rows.present(tx, hostId, row, clock.now()));
      } catch (error) {
        refused(hostId, ref, error);
        if (problems.has(hostId)) return;
      }
    }
  }

  return {
    deletes,
    async run(session: CoreSession, repair: boolean): Promise<void> {
      const { hostId, signal } = session;
      // Its installs go first, and they may still run until the host says that they are gone.
      if (!deps.isOn(hostId)) return;
      await deletes(session);
      if (problems.get(hostId) === 'key_file_insecure') return;
      if (repair) await compare(session);
      await puts(session);
      if (problems.has(hostId)) return;
      const integrations = deps.integrations();
      // Their tokens may have moved on at the host, so a person has to allow them again (§5.33.3).
      if (rows.lostGrants(hostId)) await integrations.reconnect(hostId, signal);
      await integrations.reconnect(hostId, signal);
      alive(session);
    },
  };
}
export type Delivery = ReturnType<typeof createDelivery>;

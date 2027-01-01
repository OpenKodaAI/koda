import { publishEvent, type WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { Caller, RegistryDeps } from './deps';
import { entity } from './edit';
import { hostChanged } from './records';
import { recordOf } from './rows';

/** The two things that only a person can say yes to (L24b §5.2, §5.3). */
export function createTrust(deps: RegistryDeps) {
  const { db, rows, links } = deps;

  return {
    /** Only the key that this host showed last, so that a yes is for what was on the screen. */
    async key(
      { id, sha256 }: { id: string; sha256: string },
      { principal }: Caller,
    ): Promise<void> {
      const row = rows.get(id);
      const shown = links.shown(id);
      if (shown?.sha256 !== sha256) throw new KodaError('host.key_mismatch_unconfirmed');
      // It would be blocked again at once. A look at the host after the line is gone says so (R5561).
      if (shown.check.verdict === 'revoked') throw new KodaError('host.key_mismatch');
      const commit = (tx: WriteTx) => {
        rows.update(tx, id, {
          host_key_alg: shown.alg,
          host_key_sha256: sha256,
          host_key_confirmed_at: deps.clock.now(),
        });
        publishEvent(deps, tx, 'host.key_trusted', principal, { hostId: row.id }, entity(id));
        hostChanged(deps, tx, id);
      };
      // Another key is another machine, and what was accepted was for the one before (R5352).
      const another = row.host_key_sha256 !== null && row.host_key_sha256 !== sha256;
      if (another && deps.forgetting) await deps.forgetting(id, commit);
      else db.write(commit);
      links.trusted(id);
    },

    /** Only the command as the user's file has it now, with every token in its place. */
    async command({ id, sha256 }: { id: string; sha256: string }, { principal }: Caller) {
      const row = rows.get(id);
      const { proxy } = await deps.attempts.target(recordOf(row));
      if (proxy?.sha256 !== sha256) throw new KodaError('host.proxy_command_unconfirmed');
      db.write((tx) => {
        rows.update(tx, id, { proxy_command_sha256: sha256 });
        const changed = ['proxyCommand'];
        publishEvent(deps, tx, 'host.updated', principal, { hostId: row.id, changed }, entity(id));
        hostChanged(deps, tx, id);
      });
      links.edited(id);
    },
  };
}

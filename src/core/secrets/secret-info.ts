import type { Db } from '../db';
import type { SecretInfo } from './ports';
import type { Vault } from './vault';

/**
 * `SecretInfo` (metadata only, never a value): the stored hint and whether the value could be
 * resolved now. An `unreadable` or `orphaned` row cannot be sent either, so it reads `missing`.
 */
export function createSecretInfo(deps: {
  db: Db;
  vault: Pick<Vault, 'state' | 'onUnlocked'>;
}): SecretInfo {
  const hint = deps.db.conn.prepare('select hint from secrets where id = ?').pluck();
  const status = deps.db.conn.prepare('select status from secrets where id = ?').pluck();
  return {
    hint: (secretId) => (hint.get(secretId) as string | null | undefined) ?? null,
    health(secretId) {
      if (status.get(secretId) !== 'ok') return 'missing';
      return deps.vault.state() === 'unlocked' ? 'ok' : 'locked';
    },
    onUnlocked: (fn) => deps.vault.onUnlocked(fn),
  };
}

import type { Buffer } from 'node:buffer';
import type { Principal } from '@koda/contracts/principal';
import type { KodaInputs } from '@koda/contracts/rpc';
import { KodaError } from '../kernel';
import { distinctEntries, ownerTopic, vaultTopic } from './emit';
import { checkStrength, invalidState } from './vault-commands';
import type { WrapPurpose } from './crypto';
import type { ResetSeal } from './row-mac/vault-reset';
import type { KeyRow } from './vault-keys';
import type { Reencrypt } from './vault-reencrypt';
import type { VaultContext, WrapChoice } from './vault-state';

/**
 * Vault commands that replace the data key (L03 §5.2). Rotation verifies both wraps and
 * migrates secrets and permissions. A reset orphans every secret and seals the permissions.
 */

type RekeyInput = KodaInputs['vault']['rekey'];

export function createVaultLifecycle(ctx: VaultContext, re: Reencrypt) {
  const { deps, rows } = ctx;

  async function validateWrap(row: KeyRow, key: Buffer, purpose: WrapPurpose, passphrase: string) {
    const check = await ctx.unwrapPassphrase(row, purpose, passphrase);
    const same = check?.equals(key) ?? false;
    check?.fill(0);
    if (!same) throw new KodaError('vault.wrong_passphrase');
  }

  function wrapsFor(row: KeyRow, input: RekeyInput) {
    const passphraseMode = row.wrapMethod === 'passphrase-scrypt';
    const drop = 'dropRecovery' in input && input.dropRecovery === true;
    const recoveryPass = 'recoveryPassphrase' in input ? input.recoveryPassphrase : undefined;
    if (passphraseMode && input.passphrase === undefined) {
      throw new KodaError('rpc.invalid_input', { detail: 'invalid: passphrase' });
    }
    if (row.recoveryWrappedKey && !drop && recoveryPass === undefined) {
      throw new KodaError('rpc.invalid_input', { detail: 'invalid: recoveryPassphrase' });
    }
    const choice: WrapChoice =
      passphraseMode && input.passphrase !== undefined
        ? { passphrase: input.passphrase }
        : 'safe-storage';
    return { choice, recovery: drop ? undefined : recoveryPass };
  }

  async function rekey(input: RekeyInput, principal: Principal): Promise<number> {
    await re.resume(true); // finish an earlier re-key first (L03 §6)
    const row = rows.active();
    const oldKey = row ? ctx.keys.get(row.id) : undefined;
    if (ctx.state !== 'unlocked' || !row || !oldKey) throw new KodaError('vault.locked');
    const { choice, recovery } = wrapsFor(row, input);
    if (choice !== 'safe-storage') await validateWrap(row, oldKey, 'passphrase', choice.passphrase);
    if (recovery !== undefined) {
      if (row.recoveryWrappedKey) await validateWrap(row, oldKey, 'recovery', recovery);
      else checkStrength(recovery);
    }
    const made = await ctx.prepareNewKey(choice, recovery);
    let rewrapped: number;
    try {
      rewrapped = await re.rotate(made, (tx) => {
        rows.deactivate(tx, row.id);
        ctx.newKey(tx, made);
      });
    } finally {
      // A failed preflight must not keep an unused data key. A committed rotation may resume.
      if (!ctx.keys.has(made.id)) made.key.fill(0);
    }
    deps.db.write((tx) => {
      deps.emit.emit(tx, 'vault.rekeyed', principal, { keyId: made.id, rewrapped });
      deps.feed.append(tx, [vaultTopic()]);
    });
    return rewrapped;
  }

  /**
   * `vault.reset` (L03 §4.1, §5.2) from `locked` or `unreadable`, after a native confirm. The new
   * key is wrapped by `safeStorage`; where no secure OS key store exists it fails
   * `vault.unavailable` and changes nothing (M1: the input carries no new passphrase).
   */
  async function reset(
    principal: Principal,
    seal?: () => Promise<ResetSeal> | undefined,
  ): Promise<number> {
    if (ctx.state !== 'locked' && ctx.state !== 'unreadable') throw invalidState(ctx);
    const confirmed = await deps.confirm('vault.reset.confirm_title', 'vault.reset.confirm_detail');
    if (!confirmed) throw new KodaError('rpc.cancelled');
    const secure = await ctx.secureBackend().catch(() => false);
    if (!secure)
      throw new KodaError('vault.unavailable', { detail: 'reset needs an OS key store' });
    const made = await ctx.prepareNewKey('safe-storage');
    const covered = await seal?.();
    try {
      return replaceKey(principal, made, covered);
    } finally {
      covered?.done();
    }
  }

  function replaceKey(
    principal: Principal,
    made: Awaited<ReturnType<typeof ctx.prepareNewKey>>,
    covered: ResetSeal | undefined,
  ): number {
    return deps.db.write((tx) => {
      const old = rows.active();
      if (old) rows.deactivate(tx, old.id);
      ctx.newKey(tx, made);
      const owners = tx.conn.prepare('select distinct owner_kind, owner_id from secrets').all() as {
        owner_kind: string | null;
        owner_id: string | null;
      }[];
      const orphaned = tx.conn
        .prepare(
          `update secrets set status = 'orphaned', ciphertext = x'', key_id = ?, allow_on_hosts = 0,
             rev = rev + 1, updated_at = ?`,
        )
        .run(made.id, deps.clock.now()).changes;
      rows.deleteAllBut(tx, made.id);
      deps.emit.emit(tx, 'vault.reset', principal, { keyId: made.id, orphaned });
      covered?.apply(tx.conn);
      deps.feed.append(
        tx,
        distinctEntries(owners.map((o) => ownerTopic(o.owner_kind, o.owner_id))),
      );
      ctx.activate(tx, made.id, made.key);
      return orphaned;
    });
  }

  return { rekey, reset };
}

import type { Buffer } from 'node:buffer';
import { PASSPHRASE_MIN_CHARS, type VaultState } from '@koda/contracts/entities/vault';
import type { Principal } from '@koda/contracts/principal';
import type { KodaInputs } from '@koda/contracts/rpc';
import { KodaError } from '../kernel';
import { vaultTopic } from './emit';
import type { KeyRow, Wrap } from './vault-keys';
import type { Reencrypt } from './vault-reencrypt';
import { isHostUnavailable, type VaultContext, type WrapChoice } from './vault-state';

/**
 * Vault commands that keep the data key (L03 §4.1, §5.1, §5.2): the boot step, `vault.setup`,
 * `vault.unlock` and `vault.setRecoveryPassphrase`. Callers serialise them (`vault.ts`).
 */

type SetupInput = KodaInputs['vault']['setup'];
type UnlockInput = KodaInputs['vault']['unlock'];
type RecoveryInput = KodaInputs['vault']['setRecoveryPassphrase'];

/** ≥ 12 characters after NFC (L03 §5.1). */
export function checkStrength(passphrase: string): void {
  if ([...passphrase.normalize('NFC')].length < PASSPHRASE_MIN_CHARS) {
    throw new KodaError('vault.weak_passphrase', { params: { min: PASSPHRASE_MIN_CHARS } });
  }
}

export function invalidState(ctx: VaultContext): KodaError {
  return new KodaError('vault.invalid_state', { params: { state: ctx.state } });
}

export function createVaultCommands(ctx: VaultContext, re: Reencrypt) {
  const { deps, rows, attempts } = ctx;

  /** Unwraps through `safeStorage`: unlocked, unreadable, or still locked while main is away. */
  async function tryKeychain(row: KeyRow, via: 'boot' | 'keychain-retry', principal: Principal) {
    if (!deps.keyWrapper) {
      ctx.state = 'locked';
      return;
    }
    let key: Buffer | null;
    try {
      key = await ctx.unwrapKeychain(row);
    } catch (error) {
      if (!isHostUnavailable(error)) throw error;
      ctx.state = 'locked';
      deps.logger.warn('vault unwrap deferred: main did not answer');
      return;
    }
    if (!key) {
      ctx.state = 'unreadable';
      deps.db.write((tx) => {
        deps.emit.emit(tx, 'vault.unlock_failed', principal, {
          via,
          failures: attempts.failures(),
        });
        deps.feed.append(tx, [vaultTopic()]);
      });
      return;
    }
    const unwrapped = key;
    await re.holdRetired({});
    deps.db.write((tx) => {
      ctx.activate(tx, row.id, unwrapped);
      deps.emit.emit(tx, 'vault.unlocked', principal, { via });
    });
    await re.resume();
  }

  async function createFirstKey(choice: WrapChoice, principal: Principal) {
    const made = await ctx.prepareNewKey(choice);
    deps.db.write((tx) => {
      ctx.newKey(tx, made);
      deps.emit.emit(tx, 'vault.setup', principal, {
        method: choice === 'safe-storage' ? 'safe-storage' : 'passphrase',
        rewrapped: false,
      });
      ctx.activate(tx, made.id, made.key);
    });
  }

  /** Boot step (L03 §4.1 Core rows); never blocks `ready` (L01 §5.2). */
  async function boot(): Promise<void> {
    const row = rows.active();
    if (!row) {
      if (!deps.keyWrapper) return; // headless: `uninitialized` until `vault init`
      let secure: boolean;
      try {
        secure = await ctx.secureBackend();
      } catch (error) {
        if (!isHostUnavailable(error)) throw error;
        deps.logger.warn('vault creation deferred: main did not answer');
        return;
      }
      if (!secure) {
        ctx.state = 'unavailable';
        return;
      }
      await createFirstKey('safe-storage', 'system');
      return;
    }
    ctx.state = 'locked';
    try {
      await ctx.secureBackend();
    } catch {
      // The backend name is informative only; the unwrap below decides the state.
    }
    if (row.wrapMethod === 'safe-storage') await tryKeychain(row, 'boot', 'system');
  }

  async function changeWrap(
    choice: WrapChoice,
    method: SetupInput['method'],
    principal: Principal,
  ) {
    // Change passphrase or switch method: the same data key, re-wrapped (L03 §5.2). A re-key
    // left unfinished is finished first, so no retired key keeps the old wrap.
    await re.resume(true);
    const row = rows.active();
    const key = row ? ctx.keys.get(row.id) : undefined;
    if (!row || !key) throw new KodaError('core.internal', { detail: 'unlocked without key' });
    if (choice === 'safe-storage') {
      if (row.wrapMethod === 'safe-storage') return; // a setup after the boot step: no-op
      if (!(await ctx.secureBackend())) throw new KodaError('vault.unavailable');
    }
    const wrap: Wrap = await ctx.wrap(key, row.id, choice);
    deps.db.write((tx) => {
      rows.setWrap(tx, row.id, wrap);
      deps.emit.emit(tx, 'vault.setup', principal, { method, rewrapped: true });
      deps.feed.append(tx, [vaultTopic()]);
    });
  }

  async function setup(input: SetupInput, principal: Principal): Promise<void> {
    if (ctx.state === 'locked' || ctx.state === 'unreadable') throw invalidState(ctx);
    if (input.method === 'passphrase') checkStrength(input.passphrase);
    const choice: WrapChoice =
      input.method === 'passphrase' ? { passphrase: input.passphrase } : 'safe-storage';

    if (ctx.state === 'unlocked') return changeWrap(choice, input.method, principal);

    if (choice === 'safe-storage' && !(await ctx.secureBackend())) {
      if (deps.keyWrapper) ctx.state = 'unavailable';
      throw new KodaError('vault.unavailable');
    }
    await createFirstKey(choice, principal);
  }

  async function retryKeychain(row: KeyRow, principal: Principal) {
    if (row.wrapMethod !== 'safe-storage') throw invalidState(ctx);
    await tryKeychain(row, 'keychain-retry', principal);
    // tryKeychain changes ctx.state; re-read it rather than trust the narrowing above.
    const after = ctx.state as VaultState;
    if (after === 'unlocked') return;
    throw new KodaError(after === 'unreadable' ? 'vault.unreadable' : 'vault.locked');
  }

  async function recoveryWrap(row: KeyRow, key: Buffer): Promise<Wrap | null> {
    if (ctx.state !== 'unreadable' || row.wrapMethod !== 'safe-storage') return null;
    try {
      return await ctx.wrap(key, row.id, 'safe-storage');
    } catch (error) {
      deps.logger.warn('vault re-wrap after recovery failed', { error });
      return null;
    }
  }

  async function unlock(input: UnlockInput, principal: Principal): Promise<void> {
    if (ctx.state === 'unlocked') return; // idempotent
    const row = rows.active();
    if (!row || ctx.state === 'uninitialized' || ctx.state === 'unavailable') {
      throw invalidState(ctx);
    }
    if ('retryKeychain' in input) return retryKeychain(row, principal);
    attempts.check();
    const via = 'passphrase' in input ? 'passphrase' : 'recovery';
    let key: Buffer | null;
    if ('passphrase' in input) {
      if (row.wrapMethod !== 'passphrase-scrypt') throw invalidState(ctx);
      key = await ctx.unwrapPassphrase(row, 'passphrase', input.passphrase);
    } else {
      key = await ctx.unwrapPassphrase(row, 'recovery', input.recoveryPassphrase);
    }
    if (!key) {
      deps.db.write((tx) => {
        const failures = attempts.fail(tx);
        deps.emit.emit(tx, 'vault.unlock_failed', principal, { via, failures });
      });
      throw new KodaError('vault.wrong_passphrase');
    }
    // From `unreadable`, recovery re-wraps the key for this build (L03 §4.1, §5.2).
    const rewrap = via === 'recovery' ? await recoveryWrap(row, key) : null;
    const unwrapped = key;
    await re.holdRetired(
      'passphrase' in input
        ? { passphrase: input.passphrase }
        : { recoveryPassphrase: input.recoveryPassphrase },
    );
    deps.db.write((tx) => {
      if (rewrap) rows.setWrap(tx, row.id, rewrap);
      ctx.activate(tx, row.id, unwrapped);
      deps.emit.emit(tx, 'vault.unlocked', principal, { via });
    });
    await re.resume();
  }

  async function setRecoveryPassphrase(input: RecoveryInput, principal: Principal) {
    const row = rows.active();
    const key = row ? ctx.keys.get(row.id) : undefined;
    if (ctx.state !== 'unlocked' || !row || !key) throw new KodaError('vault.locked');
    let recovery = null;
    if ('passphrase' in input) {
      checkStrength(input.passphrase);
      recovery = await ctx.recoveryWrap(key, row.id, input.passphrase);
    }
    deps.db.write((tx) => {
      rows.setRecovery(tx, row.id, recovery);
      deps.emit.emit(tx, 'vault.recovery_changed', principal, { set: recovery !== null });
      deps.feed.append(tx, [vaultTopic()]);
    });
  }

  return { boot, setup, unlock, setRecoveryPassphrase };
}

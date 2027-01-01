import type { Buffer } from 'node:buffer';
import type { VaultState, VaultStatus } from '@koda/contracts/entities/vault';
import type { Principal } from '@koda/contracts/principal';
import type { KodaInputs } from '@koda/contracts/rpc';
import { KodaError, toIso } from '../kernel';
import type { VaultInfo } from './ports';
import type { RowMac } from './row-mac/engine';
import { createVaultCommands } from './vault-commands';
import { createVaultLifecycle } from './vault-lifecycle';
import { createReencrypt } from './vault-reencrypt';
import { createVaultContext, methodOf, type VaultDeps } from './vault-state';

/**
 * The vault (L03 §4.1): one random data key, wrapped by `safeStorage` (desktop) or a passphrase
 * KEK (headless, or by choice), held in memory only. Every command runs one at a time behind the
 * boot step; boot itself never blocks `ready` (L01 §5.2).
 */
export interface Vault extends VaultInfo {
  setup(input: KodaInputs['vault']['setup'], principal: Principal): Promise<void>;
  unlock(input: KodaInputs['vault']['unlock'], principal: Principal): Promise<void>;
  setRecoveryPassphrase(
    input: KodaInputs['vault']['setRecoveryPassphrase'],
    principal: Principal,
  ): Promise<void>;
  rekey(input: KodaInputs['vault']['rekey'], principal: Principal): Promise<number>;
  reset(principal: Principal): Promise<number>;
  /** Throws the error of §4.1 for a secret read or write while not `unlocked`. */
  requireUnlocked(): void;
  /** As `requireUnlocked`, with the codes of a covered write (`folders.trust`, §3). */
  requireSigning(): void;
  /** The row MAC waits for every signer of a pending rotation. */
  signingState(): VaultState;
  /** The active key for new ciphertexts (vault unlocked). */
  activeKey(): { id: string; key: Buffer };
  /** The data key a row was sealed under, if this process holds it. */
  keyFor(keyId: string): Buffer | undefined;
  /** Shutdown: keys zeroed, state `locked` (§4.1). */
  close(): void;
  /** Attaches the row MAC (§5.14) that the covered-write members delegate to. */
  bindRowMac(engine: RowMac): void;
}

const UNBOUND = 'row MAC not bound (L03 §5.14)';

export function createVault(deps: VaultDeps): Vault {
  const ctx = createVaultContext(deps);
  let rowMac: RowMac | undefined;
  const unbound = () => new KodaError('core.internal', { detail: UNBOUND });
  const bound = (): RowMac => {
    if (!rowMac) throw unbound();
    return rowMac;
  };
  const re = createReencrypt(ctx, bound);
  const commands = createVaultCommands(ctx, re);
  const lifecycle = createVaultLifecycle(ctx, re);

  let tail: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn);
    tail = run.catch(() => undefined);
    return run;
  };

  const booted = serial(() => commands.boot()).catch((error: unknown) => {
    deps.logger.error('vault boot step failed', { error });
  });

  const status = async (): Promise<VaultStatus> => {
    await booted;
    const row = ctx.rows.active();
    return {
      state: ctx.state,
      method: methodOf(row),
      backend: ctx.backend,
      recoverySet: row?.recoveryWrappedKey != null,
      keyCreatedAt: row ? toIso(row.createdAt) : null,
    };
  };

  return {
    ready: () => booted,
    state: () => ctx.state,
    status,
    onUnlocked(fn) {
      ctx.listeners.add(fn);
      return () => ctx.listeners.delete(fn);
    },
    setup: (input, principal) => serial(() => commands.setup(input, principal)),
    unlock: (input, principal) => serial(() => commands.unlock(input, principal)),
    setRecoveryPassphrase: (input, principal) =>
      serial(() => commands.setRecoveryPassphrase(input, principal)),
    rekey: (input, principal) => serial(() => lifecycle.rekey(input, principal)),
    // §5.2, §5.14: the reset seals the covered rows in its own transaction (never re-signed as found).
    reset: (principal) => serial(() => lifecycle.reset(principal, () => rowMac?.sealForReset())),

    requireUnlocked() {
      switch (ctx.state) {
        case 'unlocked':
          return;
        case 'locked':
          throw new KodaError('vault.locked');
        case 'unreadable':
          throw new KodaError('vault.unreadable');
        case 'unavailable':
          throw new KodaError('vault.unavailable');
        case 'uninitialized':
          // Desktop: the boot step has not created the key yet. Headless: no `vault init` yet.
          throw new KodaError(deps.keyWrapper ? 'vault.locked' : 'vault.unavailable');
      }
    },
    signingState: re.signingState,
    requireSigning() {
      const state = re.signingState();
      if (state === 'unlocked') return;
      const locked = state === 'locked' || state === 'unreadable';
      throw new KodaError(
        locked || (ctx.state === 'uninitialized' && deps.keyWrapper)
          ? 'vault.locked'
          : 'vault.unavailable',
      );
    },
    activeKey() {
      const row = ctx.rows.active();
      const key = row ? ctx.keys.get(row.id) : undefined;
      if (ctx.state !== 'unlocked' || !row || !key) throw new KodaError('vault.locked');
      return { id: row.id, key };
    },
    keyFor: (keyId) => ctx.keys.get(keyId),

    prepareCovered: (changes) =>
      rowMac ? rowMac.prepareCovered(changes) : Promise.reject(unbound()),
    rowMac: (table, key, canonical, tx, ticket) =>
      bound().rowMac(table, key, canonical, tx, ticket),
    verifyRowMac: (table, key, canonical, mac) => bound().verifyRowMac(table, key, canonical, mac),
    effectiveCovered: (table, row) => bound().reader.effective(table, { ...row }),
    absentCovered: (table, row) => bound().reader.absent(table, { ...row }),
    missingCovered: (table) => (rowMac ? rowMac.reader.missing(table) : []),
    applyCovered: (tx, ticket) => bound().applyCovered(tx, ticket),
    narrowCovered: (tx, table, key, column, value, by) =>
      bound().narrow(tx, table, key, column, value, by),
    revokeCovered: (tx, table, key, by) => bound().revoke(tx, table, key, by),
    bindRowMac(engine) {
      rowMac = engine;
    },

    close() {
      ctx.wipe();
      if (ctx.state === 'unlocked') ctx.state = 'locked';
    },
  };
}

export type { VaultDeps };

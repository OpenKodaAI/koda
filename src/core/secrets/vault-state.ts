import { Buffer } from 'node:buffer';
import type { VaultState } from '@koda/contracts/entities/vault';
import type { Id } from '@koda/contracts/ids';
import type { ChangeFeed, Db, KernelMeta, WriteTx } from '../db';
import { KodaError, isKodaError, type Clock, type IdGenerator, type Logger } from '../kernel';
import {
  DATA_KEY_BYTES,
  deriveKek,
  makeCheckValue,
  newKdfParams,
  openPacked,
  sealPacked,
  verifyCheckValue,
  wrapAad,
  type RandomBytes,
  type ScryptCost,
  type WrapPurpose,
} from './crypto';
import type { Emitter } from './emit';
import { vaultTopic } from './emit';
import type { VaultKeyWrapper } from './ports';
import { createUnlockAttempts, type UnlockAttempts } from './unlock-attempts';
import {
  createKeyRows,
  type KeyRow,
  type KeyRows,
  type RecoveryWrap,
  type Wrap,
} from './vault-keys';

/**
 * The vault's memory and the helpers its commands share (L03 §4.1, §5.1): the data keys by id
 * (only in memory, zeroed at shutdown), the state, the backend main reported, and the wraps.
 */

/** Linux `safeStorage` backends that store keys in plain text: fail closed (L03 §5.1). */
const INSECURE_BACKENDS: ReadonlySet<string> = new Set(['basic_text', 'unknown']);

export interface VaultDeps {
  db: Db;
  meta: KernelMeta;
  feed: ChangeFeed;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  emit: Emitter;
  random: RandomBytes;
  /** Absent on a headless Core: only the passphrase method exists there. */
  keyWrapper: VaultKeyWrapper | undefined;
  /** HostBridge `os.confirm`: true only on an affirmative native answer (L03 §3). */
  confirm(titleKey: string, detailKey: string): Promise<boolean>;
  scryptCost: ScryptCost;
  /** Crash injection (tests): `rekey.afterBatch` after each committed re-encryption batch. */
  fault?: ((point: string) => void) | undefined;
}

export type PassphraseMethod = { passphrase: string };
export type WrapChoice = 'safe-storage' | PassphraseMethod;

export interface VaultContext {
  deps: VaultDeps;
  rows: KeyRows;
  attempts: UnlockAttempts;
  state: VaultState;
  backend: string | null;
  keys: Map<string, Buffer>;
  secureBackend(): Promise<boolean>;
  wrap(key: Buffer, keyId: string, choice: WrapChoice): Promise<Wrap>;
  recoveryWrap(key: Buffer, keyId: string, passphrase: string): Promise<RecoveryWrap>;
  unwrapPassphrase(row: KeyRow, purpose: WrapPurpose, passphrase: string): Promise<Buffer | null>;
  /**
   * Unwraps `row` through `safeStorage`; `null` when it cannot (or the check value differs).
   * Rethrows `core.no_host` / `core.host_timeout`: main did not answer, no verdict on the key.
   */
  unwrapKeychain(row: KeyRow): Promise<Buffer | null>;
  /** Holds `key` as the unlocked key; listeners run after the commit. */
  activate(tx: WriteTx, keyId: string, key: Buffer): void;
  /** Stores a prepared key as the active `vault_keys` row. */
  newKey(tx: WriteTx, made: NewKey): void;
  /** Creates and wraps a new data key (async: the wrap may ask main or run scrypt). */
  prepareNewKey(choice: WrapChoice, recovery?: string): Promise<NewKey>;
  wipe(): void;
  listeners: Set<() => void>;
}

export interface NewKey {
  id: Id<'vk'>;
  key: Buffer;
  wrap: Wrap;
  recovery: RecoveryWrap | null;
  check: Buffer;
}

export function createVaultContext(deps: VaultDeps): VaultContext {
  const rows = createKeyRows(deps.db);
  const attempts = createUnlockAttempts({ meta: deps.meta, clock: deps.clock });

  const passphraseWrap = async (key: Buffer, keyId: string, purpose: WrapPurpose, pass: string) => {
    const kdf = newKdfParams(deps.scryptCost, deps.random);
    const kek = await deriveKek(pass, kdf);
    try {
      return { wrapped: sealPacked(kek, key, wrapAad(keyId, purpose), deps.random), kdf };
    } finally {
      kek.fill(0);
    }
  };

  const ctx: VaultContext = {
    deps,
    rows,
    attempts,
    state: 'uninitialized',
    backend: null,
    keys: new Map(),
    listeners: new Set(),

    async secureBackend() {
      if (!deps.keyWrapper) return false;
      const reported = await deps.keyWrapper.backend();
      ctx.backend = reported.backend;
      return reported.asyncAvailable && !INSECURE_BACKENDS.has(reported.backend);
    },

    async wrap(key, keyId, choice) {
      if (choice === 'safe-storage') {
        if (!deps.keyWrapper) throw new KodaError('vault.unavailable');
        const wrapped = await deps.keyWrapper.wrap(key.toString('base64'));
        return { method: 'safe-storage', wrapped: Buffer.from(wrapped, 'base64'), kdf: null };
      }
      const made = await passphraseWrap(key, keyId, 'passphrase', choice.passphrase);
      return { method: 'passphrase-scrypt', wrapped: made.wrapped, kdf: made.kdf };
    },

    recoveryWrap: (key, keyId, passphrase) => passphraseWrap(key, keyId, 'recovery', passphrase),

    async unwrapPassphrase(row, purpose, passphrase) {
      const wrapped = purpose === 'recovery' ? row.recoveryWrappedKey : row.wrappedKey;
      const kdf = purpose === 'recovery' ? row.recoveryKdfParams : row.kdfParams;
      if (!wrapped || !kdf) return null;
      const kek = await deriveKek(passphrase, kdf);
      try {
        const key = openPacked(kek, wrapped, wrapAad(row.id, purpose));
        if (!key || key.length !== DATA_KEY_BYTES) return null;
        return verifyCheckValue(key, row.id, row.checkValue) ? key : null;
      } finally {
        kek.fill(0);
      }
    },

    async unwrapKeychain(row) {
      if (!deps.keyWrapper) return null;
      let key: Buffer;
      try {
        key = Buffer.from(
          await deps.keyWrapper.unwrap(row.wrappedKey.toString('base64')),
          'base64',
        );
      } catch (error) {
        if (isHostUnavailable(error)) throw error;
        return null;
      }
      if (key.length !== DATA_KEY_BYTES || !verifyCheckValue(key, row.id, row.checkValue)) {
        key.fill(0);
        return null;
      }
      return key;
    },

    activate(tx, keyId, key) {
      ctx.keys.set(keyId, key);
      ctx.state = 'unlocked';
      attempts.clear(tx);
      deps.feed.append(tx, [vaultTopic()]);
      tx.afterCommit(() => {
        for (const fn of ctx.listeners) {
          try {
            fn();
          } catch (error) {
            deps.logger.error('vault unlock listener failed', { error });
          }
        }
      });
    },

    async prepareNewKey(choice, recovery) {
      const id = deps.ids.next('vk');
      const key = deps.random(DATA_KEY_BYTES);
      const wrap = await ctx.wrap(key, id, choice);
      const recoveryWrap = recovery ? await ctx.recoveryWrap(key, id, recovery) : null;
      return { id, key, wrap, recovery: recoveryWrap, check: makeCheckValue(key, id, deps.random) };
    },

    newKey(tx, made) {
      rows.insert(tx, {
        id: made.id,
        wrap: made.wrap,
        recovery: made.recovery,
        check: made.check,
        at: deps.clock.now(),
      });
    },

    wipe() {
      for (const key of ctx.keys.values()) key.fill(0);
      ctx.keys.clear();
    },
  };
  return ctx;
}

/** The method name of the contract for a stored wrap method. */
export function methodOf(row: KeyRow | undefined): 'safe-storage' | 'passphrase' | null {
  if (!row) return null;
  return row.wrapMethod === 'safe-storage' ? 'safe-storage' : 'passphrase';
}

/** Main did not answer (headless, restarting, timeout): not a verdict on the key. */
export function isHostUnavailable(error: unknown): boolean {
  return (
    isKodaError(error) && (error.code === 'core.no_host' || error.code === 'core.host_timeout')
  );
}

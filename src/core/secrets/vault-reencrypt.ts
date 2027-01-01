import type { Buffer } from 'node:buffer';
import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import { open, seal, secretAad } from './crypto';
import type { RowMac } from './row-mac/engine';
import type { RekeyRows, RekeyTarget } from './row-mac/rekey';
import type { KeyRow } from './vault-keys';
import type { VaultContext } from './vault-state';

/**
 * Re-encryption under the active key (L03 §5.2) and its resumption (§6 "Re-key interrupted").
 * Each batch of 200 rows is its own transaction and every row records its `key_id`, so a re-key
 * that dies mid-way leaves a readable mix. A pending key may still sign permissions even after
 * the last secret moved. Keep its wrap available through the final retirement transaction.
 */

export const REKEY_BATCH = 200;

interface SecretCipherRow {
  id: string;
  kind: string;
  key_id: string;
  nonce: Buffer;
  ciphertext: Buffer;
  status: string;
}

/** What the unlock that just succeeded can open a retired key's wrap with. */
export interface RetiredUnwrap {
  passphrase?: string;
  recoveryPassphrase?: string;
}

export function createReencrypt(ctx: VaultContext, rowMac: () => Pick<RowMac, 'rekey'>) {
  const { deps, rows } = ctx;
  let missingSigner = false;

  function moveSecrets(tx: WriteTx, batch: SecretCipherRow[], oldKey: Buffer, target: RekeyTarget) {
    const resealed = tx.conn.prepare(
      'update secrets set nonce = ?, ciphertext = ?, key_id = ? where id = ?',
    );
    // Orphaned or damaged rows carry no value to re-seal. Only their key id moves.
    const moved = tx.conn.prepare(
      `update secrets set key_id = ?,
        status = case when status = 'ok' then 'unreadable' else status end where id = ?`,
    );
    let rewrapped = 0;
    for (const row of batch) {
      const plain =
        row.status === 'ok' ? open(oldKey, row, secretAad(row.id, row.key_id, row.kind)) : null;
      if (!plain) {
        moved.run(target.id, row.id);
        continue;
      }
      try {
        const sealed = seal(target.key, plain, secretAad(row.id, target.id, row.kind), deps.random);
        resealed.run(sealed.nonce, sealed.ciphertext, target.id, row.id);
        rewrapped += 1;
      } finally {
        plain.fill(0);
      }
    }
    return rewrapped;
  }

  function migrate(target: RekeyTarget, covered: RekeyRows): number {
    const select = deps.db.conn.prepare(
      'select id, kind, key_id, nonce, ciphertext, status from secrets where key_id = ? limit ?',
    );
    let rewrapped = 0;
    for (const [oldId, oldKey] of ctx.keys) {
      if (oldId === target.id) continue;
      for (;;) {
        const moved = deps.db.write((tx) => {
          const batch = select.all(oldId, REKEY_BATCH) as SecretCipherRow[];
          rewrapped += moveSecrets(tx, batch, oldKey, target);
          return batch.length + covered.batch(tx, REKEY_BATCH - batch.length);
        });
        if (moved === 0) break;
        deps.fault?.('rekey.afterBatch');
      }
    }
    return rewrapped;
  }

  /** Re-seal the state and local anchor in the activation transaction (L03 §5.2). */
  function rotate(target: RekeyTarget, activate?: (tx: WriteTx) => void): Promise<number> {
    return rowMac().rekey(target, (covered) => {
      if (activate) {
        deps.db.write((tx) => {
          activate(tx);
          covered.activate(tx);
          tx.afterCommit(() => ctx.keys.set(target.id, target.key));
        });
      }
      const count = migrate(target, covered);
      deps.db.write((tx) => {
        covered.finish(tx);
        rows.retireUnused(tx, deps.clock.now());
      });
      for (const [id, key] of ctx.keys) {
        if (id === target.id) continue;
        key.fill(0);
        ctx.keys.delete(id);
      }
      return count;
    });
  }

  async function unwrapOne(row: KeyRow, how: RetiredUnwrap): Promise<Buffer | null> {
    if (how.recoveryPassphrase !== undefined && row.recoveryWrappedKey) {
      const key = await ctx.unwrapPassphrase(row, 'recovery', how.recoveryPassphrase);
      if (key) return key;
    }
    if (row.wrapMethod === 'passphrase-scrypt') {
      return how.passphrase === undefined
        ? null
        : ctx.unwrapPassphrase(row, 'passphrase', how.passphrase);
    }
    return ctx.unwrapKeychain(row);
  }

  /** A key awaiting retirement may still sign rows even when no secret references it (§6). */
  async function holdRetired(how: RetiredUnwrap): Promise<void> {
    missingSigner = false;
    for (const row of rows.referencedRetired()) {
      if (ctx.keys.has(row.id)) continue;
      try {
        const key = await unwrapOne(row, how);
        if (key) ctx.keys.set(row.id, key);
        else deps.logger.warn('vault: a retired key could not be unwrapped', { keyId: row.id });
      } catch (error) {
        deps.logger.warn('vault: a retired key could not be unwrapped', { keyId: row.id, error });
      }
      if (row.retiredAt === null && !ctx.keys.has(row.id)) missingSigner = true;
    }
  }

  // The active key can still open its own secrets. Treating an unavailable signer as a bad
  // signature would permanently replace valid permissions before verification was possible.
  const signingState = () => (missingSigner ? ('locked' as const) : ctx.state);

  /**
   * Finishes an interrupted re-key (unlocked vault): re-encrypts what is still under a held
   * retired key, then retires it. A failure is logged; the mix stays readable and the next unlock
   * tries again.
   */
  async function resume(required = false): Promise<void> {
    const active = rows.active();
    const key = active ? ctx.keys.get(active.id) : undefined;
    if (required && missingSigner) throw new KodaError('vault.locked');
    if (missingSigner || !active || !key || ctx.keys.size < 2) return;
    try {
      const rewrapped = await rotate({ id: active.id, key });
      deps.logger.info('vault: interrupted rekey finished', { rewrapped });
    } catch (error) {
      if (required) throw error;
      deps.logger.warn('vault: rekey resume failed; retried at the next unlock', { error });
    }
  }

  return { rotate, holdRetired, resume, signingState };
}

export type Reencrypt = ReturnType<typeof createReencrypt>;

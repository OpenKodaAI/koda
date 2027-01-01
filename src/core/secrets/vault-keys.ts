import { Buffer } from 'node:buffer';
import * as z from 'zod';
import type { Id } from '@koda/contracts/ids';
import type { Db, WriteTx } from '../db';
import { KodaError } from '../kernel';
import type { KdfParams } from './crypto';

/** `vault_keys` rows (L02 §2.2). Wraps are stored as bytes; KDF params as JSON. */

export type WrapMethod = 'safe-storage' | 'passphrase-scrypt';

export interface KeyRow {
  id: Id<'vk'>;
  status: 'active' | 'retired';
  wrapMethod: WrapMethod;
  wrappedKey: Buffer;
  kdfParams: KdfParams | null;
  recoveryWrappedKey: Buffer | null;
  recoveryKdfParams: KdfParams | null;
  checkValue: Buffer;
  createdAt: number;
  retiredAt: number | null;
}

interface RawRow {
  id: Id<'vk'>;
  status: 'active' | 'retired';
  wrap_method: WrapMethod;
  wrapped_key: Buffer;
  kdf_params: string | null;
  recovery_wrapped_key: Buffer | null;
  recovery_kdf_params: string | null;
  check_value: Buffer;
  created_at: number;
  retired_at: number | null;
}

const KdfParamsSchema = z.strictObject({
  N: z.number().int().min(2),
  r: z.number().int().min(1),
  p: z.number().int().min(1),
  salt: z.string().min(1).max(64),
});

/** Stored KDF params are data from disk: parsed before use (AGENTS.md rule 5). */
function parseKdf(raw: string | null): KdfParams | null {
  if (raw === null) return null;
  const parsed = KdfParamsSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) throw new KodaError('vault.unreadable', { detail: 'bad kdf_params' });
  return parsed.data;
}

function fromRaw(raw: RawRow): KeyRow {
  return {
    id: raw.id,
    status: raw.status,
    wrapMethod: raw.wrap_method,
    wrappedKey: Buffer.from(raw.wrapped_key),
    kdfParams: parseKdf(raw.kdf_params),
    recoveryWrappedKey: raw.recovery_wrapped_key ? Buffer.from(raw.recovery_wrapped_key) : null,
    recoveryKdfParams: parseKdf(raw.recovery_kdf_params),
    checkValue: Buffer.from(raw.check_value),
    createdAt: raw.created_at,
    retiredAt: raw.retired_at,
  };
}

export interface Wrap {
  method: WrapMethod;
  wrapped: Buffer;
  kdf: KdfParams | null;
}

export interface RecoveryWrap {
  wrapped: Buffer;
  kdf: KdfParams;
}

export function createKeyRows(db: Db) {
  const active = db.conn.prepare("select * from vault_keys where status = 'active'");
  const referencedRetired = db.conn.prepare(
    `select * from vault_keys where status = 'retired'
       and (retired_at is null or exists (select 1 from secrets where secrets.key_id = vault_keys.id))
     order by created_at`,
  );
  return {
    active(): KeyRow | undefined {
      const raw = active.get() as RawRow | undefined;
      return raw ? fromRaw(raw) : undefined;
    },
    /** Keys pending the final retirement transaction, or still referenced by secrets (L03 §6). */
    referencedRetired(): KeyRow[] {
      return (referencedRetired.all() as RawRow[]).map(fromRaw);
    },
    insert(
      tx: WriteTx,
      row: { id: Id<'vk'>; wrap: Wrap; recovery: RecoveryWrap | null; check: Buffer; at: number },
    ): void {
      tx.conn
        .prepare(
          `insert into vault_keys (id, status, wrap_method, wrapped_key, kdf_params,
             recovery_wrapped_key, recovery_kdf_params, check_value, created_at)
           values (?, 'active', ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          row.id,
          row.wrap.method,
          row.wrap.wrapped,
          row.wrap.kdf ? JSON.stringify(row.wrap.kdf) : null,
          row.recovery?.wrapped ?? null,
          row.recovery ? JSON.stringify(row.recovery.kdf) : null,
          row.check,
          row.at,
        );
    },
    setWrap(tx: WriteTx, id: string, wrap: Wrap): void {
      tx.conn
        .prepare(
          'update vault_keys set wrap_method = ?, wrapped_key = ?, kdf_params = ? where id = ?',
        )
        .run(wrap.method, wrap.wrapped, wrap.kdf ? JSON.stringify(wrap.kdf) : null, id);
    },
    setRecovery(tx: WriteTx, id: string, recovery: RecoveryWrap | null): void {
      tx.conn
        .prepare(
          'update vault_keys set recovery_wrapped_key = ?, recovery_kdf_params = ? where id = ?',
        )
        .run(recovery?.wrapped ?? null, recovery ? JSON.stringify(recovery.kdf) : null, id);
    },
    /** Moves the active key aside (`retired_at` is set once no row references it). */
    deactivate(tx: WriteTx, id: string): void {
      tx.conn.prepare("update vault_keys set status = 'retired' where id = ?").run(id);
    },
    /** Called only after the last covered signature moved. Check the remaining secret references. */
    retireUnused(tx: WriteTx, at: number): void {
      tx.conn
        .prepare(
          `update vault_keys set retired_at = ? where status = 'retired' and retired_at is null
             and not exists (select 1 from secrets where secrets.key_id = vault_keys.id)`,
        )
        .run(at);
    },
    /** Deletes every key except `keep` (after a reset nothing references them). */
    deleteAllBut(tx: WriteTx, keep: string): void {
      tx.conn.prepare('delete from vault_keys where id <> ?').run(keep);
    },
  };
}

export type KeyRows = ReturnType<typeof createKeyRows>;

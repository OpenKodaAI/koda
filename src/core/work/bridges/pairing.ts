import { createHash, timingSafeEqual } from 'node:crypto';
import { BRIDGE_LIMITS } from '@koda/contracts/entities/chat-bridge';
import type { WriteTx } from '../../db';
import type { BridgesDeps, ChatMessage } from './ports';

/** Pairing by a code that only the desktop shows (L18 §5.14 rule 1). */

const LIFETIME = 10 * 60_000;
const ATTEMPTS = 5;
const LENGTH = 8;
/** Without characters that look alike. 32 of them, so a byte maps evenly. */
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

const digest = (code: string) => createHash('sha256').update(code).digest();

export interface PairingRow {
  external_user_id: string;
  label: string;
  is_owner: number;
  paired_at: number;
  paused_notice_at: number | null;
}

/** `/pair CODE`, also with the bot's name as Telegram writes it. Null: another kind of message. */
export function pairCommand(text: string): { code: string } | null {
  const found = /^\s*\/pair(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text);
  return found && { code: (found[1] ?? '').replace(/[\s-]/g, '').toUpperCase().slice(0, 64) };
}

export function createPairing(deps: Pick<BridgesDeps, 'db' | 'clock' | 'engine' | 'randomBytes'>) {
  const { db, clock } = deps;

  const get = (accountId: string, senderId: string) =>
    db.conn
      .prepare<[string, string], PairingRow>(
        'select * from bridge_pairings where account_id = ? and external_user_id = ?',
      )
      .get(accountId, senderId);
  const list = (accountId: string) =>
    db.conn
      .prepare<[string], PairingRow>(
        'select * from bridge_pairings where account_id = ? order by paired_at, external_user_id',
      )
      .all(accountId);

  const forget = (tx: WriteTx, accountId: string) =>
    tx.conn.prepare('delete from bridge_codes where account_id = ?').run(accountId);

  function remove(tx: WriteTx, accountId: string, senderId: string): boolean {
    const gone = tx.conn
      .prepare('delete from bridge_pairings where account_id = ? and external_user_id = ?')
      .run(accountId, senderId);
    if (gone.changes === 0) return false;
    for (const table of ['bridge_chats', 'bridge_replies'])
      tx.conn
        .prepare(`delete from ${table} where account_id = ? and external_user_id = ?`)
        .run(accountId, senderId);
    deps.engine.close(tx, { accountId, senderId });
    return true;
  }

  function open(tx: WriteTx, accountId: string, isOwner: boolean) {
    const code = Array.from(deps.randomBytes(LENGTH), (byte) => ALPHABET[byte % 32]).join('');
    const expiresAt = clock.now() + LIFETIME;
    forget(tx, accountId);
    tx.conn
      .prepare(
        `insert into bridge_codes (account_id, code_hash, expires_at, is_owner)
         values (?, ?, ?, ?)`,
      )
      .run(accountId, digest(code).toString('hex'), expiresAt, isOwner ? 1 : 0);
    return { code, expiresAt };
  }

  /** The code that waits for its sender. */
  function waiting(tx: WriteTx, accountId: string): { code_hash: string; is_owner: number } | null {
    const row = tx.conn
      .prepare('select code_hash, expires_at, is_owner from bridge_codes where account_id = ?')
      .get(accountId) as { code_hash: string; expires_at: number; is_owner: number } | undefined;
    if (!row) return null;
    if (row.expires_at > clock.now()) return row;
    forget(tx, accountId);
    return null;
  }
  const fits = (row: { code_hash: string }, code: string) =>
    timingSafeEqual(Buffer.from(row.code_hash, 'hex'), digest(code));

  /** A whole group has read this text. True when that ended the open code. */
  function expose(tx: WriteTx, accountId: string, code: string): boolean {
    const row = waiting(tx, accountId);
    if (!row || !fits(row, code)) return false;
    forget(tx, accountId);
    return true;
  }

  /** True once the sender is paired. A wrong code says nothing to whoever sent it. */
  function redeem(tx: WriteTx, accountId: string, message: ChatMessage, code: string): boolean {
    const row = waiting(tx, accountId);
    if (!row) return false;
    if (!fits(row, code)) {
      tx.conn
        .prepare('update bridge_codes set wrong_attempts = wrong_attempts + 1 where account_id = ?')
        .run(accountId);
      tx.conn
        .prepare('delete from bridge_codes where account_id = ? and wrong_attempts >= ?')
        .run(accountId, ATTEMPTS);
      return false;
    }
    const before = get(accountId, message.senderId);
    if (!before && list(accountId).length >= BRIDGE_LIMITS.pairings) return false;
    forget(tx, accountId);
    // An owner's conversation never goes on as someone else's, nor the other way round.
    if (before && before.is_owner !== row.is_owner) remove(tx, accountId, message.senderId);
    tx.conn
      .prepare(
        `insert into bridge_pairings (account_id, external_user_id, label, is_owner, paired_at)
         values (?, ?, ?, ?, ?)
         on conflict do update set label = excluded.label, paired_at = excluded.paired_at`,
      )
      .run(
        accountId,
        message.senderId,
        message.senderName.slice(0, BRIDGE_LIMITS.labelMax),
        row.is_owner,
        clock.now(),
      );
    return true;
  }

  return { get, list, open, expose, redeem, remove };
}

export type Pairing = ReturnType<typeof createPairing>;

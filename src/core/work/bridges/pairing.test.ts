import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import * as inbox from './inbox';
import { createPairing, pairCommand } from './pairing';
import type { ChatMessage } from './ports';

const ACCOUNT = 'acc_1';
const MINUTE = 60_000;
let t: MigratedTestDb;
let seed = 0;
const close = vi.fn();
const setup = () =>
  createPairing({
    db: t.db,
    clock: t.clock,
    engine: { close } as unknown as Parameters<typeof createPairing>[0]['engine'],
    randomBytes: (size) => Uint8Array.from({ length: size }, () => (seed += 7) % 256),
  });
let pairing: ReturnType<typeof setup>;

beforeEach(() => {
  t = migratedTestDb();
  t.db.conn.exec(
    `insert into integration_accounts (id, integration_id, external_id, name, handle, auth_method,
       connected_at) values ('${ACCOUNT}', 'telegram', 'bot', 'Bot', 'bot', 'token', 0)`,
  );
  close.mockClear();
  pairing = setup();
});
afterEach(() => t.close());

const message = (senderId: string, text = 'Hello', messageId = '1'): ChatMessage => ({
  chatId: senderId,
  messageId,
  senderId,
  senderName: `Person ${senderId}`,
  group: false,
  text,
  files: [],
  sentAt: 0,
});
const open = (isOwner = true) => t.db.write((tx) => pairing.open(tx, ACCOUNT, isOwner));
const redeem = (code: string, senderId = '7') =>
  t.db.write((tx) => pairing.redeem(tx, ACCOUNT, message(senderId), code));
const wrong = 'AAAAAAAA';

it('L18 AC 29: a code works for ten minutes, once, and only the newest one', () => {
  const first = open();
  expect(first.code).toMatch(/^[2-9A-HJ-NP-Z]{8}$/);
  expect(first.expiresAt).toBe(t.clock.now() + 10 * MINUTE);
  const second = open();
  expect(redeem(first.code)).toBe(false);
  t.clock.advance(10 * MINUTE - 1);
  expect(redeem(second.code)).toBe(true);
  expect(redeem(second.code, '8')).toBe(false);
  const late = open();
  t.clock.advance(10 * MINUTE);
  expect(redeem(late.code, '8')).toBe(false);
  expect(pairing.list(ACCOUNT)).toHaveLength(1);
});

it('L18 AC 29: five wrong codes end the right one', () => {
  const { code } = open();
  for (let i = 0; i < 4; i += 1) expect(redeem(wrong)).toBe(false);
  expect(redeem(code)).toBe(true);
  const next = open();
  for (let i = 0; i < 5; i += 1) expect(redeem(wrong, '8')).toBe(false);
  expect(redeem(next.code, '8')).toBe(false);
});

it('L18 AC 29: the database has a hash of the code, not the code', () => {
  const { code } = open();
  expect(JSON.stringify(t.db.conn.prepare('select * from bridge_codes').all())).not.toContain(code);
});

it('L18 AC 59: a sender who becomes someone else’s voice starts new conversations', () => {
  redeem(open(false).code);
  expect(close).not.toHaveBeenCalled();
  redeem(open(false).code);
  expect(close).not.toHaveBeenCalled();
  redeem(open(true).code);
  expect(close).toHaveBeenCalledWith(expect.anything(), { accountId: ACCOUNT, senderId: '7' });
  expect(pairing.get(ACCOUNT, '7')?.is_owner).toBe(1);
});

it('L18 AC 29: an account has twenty pairings at most', () => {
  for (let i = 0; i < 20; i += 1) expect(redeem(open().code, String(100 + i))).toBe(true);
  const { code } = open();
  expect(redeem(code, '999')).toBe(false);
  // Someone who has one may still renew it.
  expect(redeem(code, '100')).toBe(true);
});

it('L18 AC 29: the command is only the command', () => {
  expect(pairCommand('/pair abcd-efgh')).toEqual({ code: 'ABCDEFGH' });
  expect(pairCommand('/pair@koda_bot ABCD EFGH')).toEqual({ code: 'ABCDEFGH' });
  expect(pairCommand('/pair')).toEqual({ code: '' });
  expect(pairCommand('/pairing')).toBeNull();
  expect(pairCommand('Send me /pair ABCDEFGH')).toBeNull();
});

it('L18 AC 62: the messages that wait have a bound, a last try and an age', () => {
  const put = (id: string, now = t.clock.now()) =>
    t.db.write((tx) => inbox.put(tx, ACCOUNT, message('7', id, id), now));
  for (let i = 0; i < inbox.INBOX_MAX; i += 1) expect(put(String(i))).toBe(true);
  expect(put('one more')).toBe(false);

  // One that fails does not hold up the others, and is tried three times.
  const ids: (string | undefined)[] = [];
  for (let i = 0; i < 3; i += 1) ids.push(inbox.next(t.db, ACCOUNT, new Set())?.message.messageId);
  expect(ids).toEqual(['0', '1', '2']);
  t.db.conn.prepare("update bridge_inbox set attempts = 2 where message_id = '7:0'").run();
  t.db.conn.prepare("delete from bridge_inbox where message_id <> '7:0'").run();
  expect(inbox.next(t.db, ACCOUNT, new Set(['7:0']))).toBeNull();
  expect(inbox.next(t.db, ACCOUNT, new Set())?.id).toBe('7:0');
  // The Core went down before it said that the failure had another reason.
  expect(inbox.next(t.db, ACCOUNT, new Set())).toBeNull();
  expect(t.db.write((tx) => inbox.expired(tx, ACCOUNT, t.clock.now()))).toBe(1);

  put('old');
  t.clock.advance(24 * 60 * MINUTE);
  put('new');
  expect(t.db.write((tx) => inbox.expired(tx, ACCOUNT, t.clock.now()))).toBe(1);
  expect(inbox.next(t.db, ACCOUNT, new Set())?.message.messageId).toBe('new');
});

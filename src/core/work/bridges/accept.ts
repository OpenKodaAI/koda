import type { WriteTx } from '../../db';
import type { BridgeUpdate } from '../../engine';
import type { Drops } from './drops';
import * as inbox from './inbox';
import type { NoticeKey } from './notices';
import { pairCommand, type Pairing } from './pairing';
import { wrote } from './places';
import type { BridgeAccount, BridgesDeps, ChatMessage, Transport } from './ports';

/** What is decided at once about a message, and what the sender hears of a refusal (§5.14). */

const HOUR = 3_600_000;
const FILES_MAX = 10;

/** A name is shown to the model as text, so an empty or endless one is replaced. */
export const nameOf = ({ senderName, senderId }: { senderName: string; senderId: string }) =>
  senderName.trim().slice(0, 200).trim() || senderId;

export interface InboundDeps extends Pick<
  BridgesDeps,
  | 'db'
  | 'clock'
  | 'logger'
  | 'engine'
  | 'agents'
  | 'attachments'
  | 'budgetAllows'
  | 'engagedAt'
  | 'locale'
  | 'api'
> {
  pairing: Pairing;
  drops: Drops;
  account(id: string): BridgeAccount | undefined;
  transport(accountId: string): Transport | undefined;
  /** Says one of the Core's own sentences in the chat, as well as it can. */
  say(
    accountId: string,
    message: ChatMessage,
    key: NoticeKey,
    params?: Record<string, string>,
  ): void;
  /** Messages that were given up. */
  lost(tx: WriteTx, accountId: string): void;
  changed(tx: WriteTx, accountId: string): void;
  /** After the commit: there is work for the account. */
  accepted(accountId: string): void;
}

export const update = (account: BridgeAccount, message: ChatMessage): BridgeUpdate => ({
  kind: 'bridge',
  accountId: account.id as BridgeUpdate['accountId'],
  chatId: message.chatId,
  senderId: message.senderId,
  senderName: message.senderName,
  group: message.group,
  deliveryId: message.messageId,
  text: message.text,
  ...(message.files.length > 0 ? { files: Math.min(message.files.length, FILES_MAX) } : {}),
});

export function createAccept(deps: InboundDeps) {
  const { clock, pairing, drops, engine } = deps;

  function drop(
    tx: WriteTx,
    account: BridgeAccount,
    message: ChatMessage,
    reason: Parameters<Drops['record']>[1]['reason'],
  ): void {
    const { id: accountId, agentId } = account;
    drops.record(tx, { accountId, chatId: message.chatId, reason, agentId });
    deps.changed(tx, accountId);
    if (reason === 'rate') slowDown(tx, accountId, message);
    if (reason === 'kill-switch') pausedNotice(tx, accountId, message);
  }

  function slowDown(tx: WriteTx, accountId: string, message: ChatMessage): void {
    const now = clock.now();
    const told = tx.conn
      .prepare(
        `update bridge_chats set slowdown_notice_at = ?
          where account_id = ? and chat_id = ? and external_user_id = ?
            and (slowdown_notice_at is null or slowdown_notice_at <= ?)`,
      )
      .run(now, accountId, message.chatId, message.senderId, now - HOUR);
    if (told.changes > 0) tx.afterCommit(() => deps.say(accountId, message, 'slow_down'));
  }

  /** Once for each time that the kill switch was engaged. */
  function pausedNotice(tx: WriteTx, accountId: string, message: ChatMessage): void {
    const since = deps.engagedAt();
    if (since === null) return;
    const told = tx.conn
      .prepare(
        `update bridge_pairings set paused_notice_at = ?
          where account_id = ? and external_user_id = ?
            and (paused_notice_at is null or paused_notice_at < ?)`,
      )
      .run(clock.now(), accountId, message.senderId, Date.parse(since));
    if (told.changes > 0) tx.afterCommit(() => deps.say(accountId, message, 'paused_notice'));
  }

  /** What is decided at once. Only a paired sender's message is written down. */
  function accept(tx: WriteTx, account: BridgeAccount, message: ChatMessage): void {
    const command = pairCommand(message.text);
    if (command) {
      // Everybody in a group reads the code, so there it pairs nobody and is worth nothing after it.
      if (message.group) {
        if (pairing.expose(tx, account.id, command.code))
          tx.afterCommit(() => deps.say(account.id, message, 'code_exposed'));
        return;
      }
      if (deps.engagedAt() !== null) return drop(tx, account, message, 'kill-switch');
      if (!pairing.redeem(tx, account.id, message, command.code)) {
        if (!pairing.get(account.id, message.senderId)) drop(tx, account, message, 'unpaired');
        return;
      }
      deps.changed(tx, account.id);
      const agent = account.agentId === null ? undefined : deps.agents.get(account.agentId);
      if (agent)
        tx.afterCommit(() => deps.say(account.id, message, 'paired', { agent: agent.name }));
      return;
    }
    if (message.text.trim() === '' && message.files.length === 0) return;
    if (!pairing.get(account.id, message.senderId)) {
      // The engine keeps it as context of the group. Discord is asked for its own history.
      if (message.group && message.text.trim() !== '' && account.vendor !== 'discord')
        engine.deliver({ ...update(account, message), files: 0 }, tx);
      return drop(tx, account, message, 'unpaired');
    }
    // Nothing is replayed after a release, so it is not written down either.
    if (deps.engagedAt() !== null) return drop(tx, account, message, 'kill-switch');
    wrote(tx, account.id, message);
    if (!inbox.put(tx, account.id, message, clock.now())) drop(tx, account, message, 'rate');
  }

  return { drop, accept };
}

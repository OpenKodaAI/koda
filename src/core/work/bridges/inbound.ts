import * as z from 'zod';
import type { WriteTx } from '../../db';
import type { BridgeUpdate, DeliveryResult } from '../../engine';
import { asKodaError } from '../../kernel';
import { createAccept, nameOf, update, type InboundDeps } from './accept';
import * as inbox from './inbox';
import { overLimit } from './limits';
import { createSources, words } from './files';
import { pairCommand } from './pairing';
import { keepChat, threadKeyOf, writeCursor } from './places';
import type { BridgeAccount, ChatMessage, Cursor, HistoryLine } from './ports';
import { readSettings } from './settings';

/** From a vendor's message to a run of the bound agent (L18 §5.14 rules 1 to 7). */

const RETRY = 30_000;
const TEXT_MAX = 100_000;
/** The agent cannot start now, for example while the vault is locked. The message is not at fault. */
const ELSEWHERE = /^(vault|agent|provider|runtime)\.|^rpc\.cancelled$/;

const idText = z.string().regex(/^[^:\s\p{Cc}]{1,512}$/u);
const IdsSchema = z.object({ chatId: idText, senderId: idText.max(128), messageId: idText });

export function createInbound(deps: InboundDeps) {
  const { db, clock, engine } = deps;
  const { drop, accept } = createAccept(deps);
  const working = new Map<string, Promise<void>>();
  const sources = createSources(deps);

  async function history(
    account: BridgeAccount,
    message: ChatMessage,
    signal: AbortSignal,
  ): Promise<HistoryLine[] | undefined> {
    if (!message.group) return undefined;
    try {
      const lines = await deps.transport(account.id)?.history?.(message, signal);
      return lines
        ?.filter(({ text }) => text.trim() !== '' && !pairCommand(text))
        .map((line) => ({ ...line, senderName: nameOf(line) }));
    } catch (error) {
      signal.throwIfAborted();
      deps.logger.warn('chat history not read', { code: asKodaError(error).code });
      return undefined;
    }
  }

  function settle(
    tx: WriteTx,
    account: BridgeAccount,
    message: ChatMessage,
    result: DeliveryResult,
  ): void {
    if (result.status === 'dropped') drop(tx, account, message, result.reason);
    if (result.status === 'queued') keepChat(tx, account.id, message, result.conversationId);
    inbox.take(tx, account.id, inbox.inboxId(message));
  }

  async function handle(
    account: BridgeAccount,
    message: ChatMessage,
    signal: AbortSignal,
  ): Promise<void> {
    const settings = readSettings(db.conn, account.id);
    const input = update(account, message);
    const opened = db.write((tx) => {
      rebound(tx, account, message);
      return engine.open(input, tx);
    });
    if (opened.status !== 'open')
      return db.write((tx) => settle(tx, account, message, { ...opened }));
    if (overLimit({ db, clock }, threadKeyOf(account.id, message), settings))
      return db.write((tx) => {
        keepChat(tx, account.id, message, opened.conversationId);
        drop(tx, account, message, 'rate');
        inbox.take(tx, account.id, inbox.inboxId(message));
      });
    const context = await history(account, message, signal);
    const full = { ...input, ...(context ? { context } : {}) };
    if (message.files.length === 0)
      return db.write((tx) => settle(tx, account, message, engine.deliver(full, tx)));
    await withFiles(account, message, full, opened, signal);
  }

  async function withFiles(
    account: BridgeAccount,
    message: ChatMessage,
    input: BridgeUpdate,
    { agentId, conversationId }: { agentId: string; conversationId: string },
    signal: AbortSignal,
  ): Promise<void> {
    class Refused extends Error {
      constructor(readonly result: DeliveryResult) {
        super();
      }
    }
    try {
      await deps.attachments.receive({
        agentId,
        conversationId,
        signal,
        files: await sources(account.id, message, signal),
        voiceChoice() {
          const row = readSettings(db.conn, account.id);
          return row.transcribe_voice === 1 &&
            row.transcribe_ack_at !== null &&
            row.transcribe_model
            ? { modelId: row.transcribe_model, acknowledgedAt: row.transcribe_ack_at }
            : undefined;
        },
        budgetAllows: () => deps.budgetAllows(agentId),
        createMessage(tx, intake) {
          const text = words(deps.locale(), message, intake);
          const result = engine.deliver({ ...input, text, files: intake.uploads.length }, tx);
          // The files belong to no message then, so their transaction is undone as well.
          if (result.status !== 'queued') throw new Refused(result);
          settle(tx, account, message, result);
          return result.messageId;
        },
      });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      db.write((tx) => settle(tx, account, message, error.result));
    }
  }

  /** The account answers through another agent now: the old conversation stays with the old one. */
  function rebound(tx: WriteTx, account: BridgeAccount, message: ChatMessage): void {
    const { id: accountId, agentId } = account;
    const { chatId, senderId } = message;
    const lead = tx.conn
      .prepare('select lead_agent_id from conversations where external_thread_key = ?')
      .pluck()
      .get(threadKeyOf(accountId, message));
    if (lead !== undefined && lead !== agentId) engine.close(tx, { accountId, senderId, chatId });
  }

  async function work(accountId: string, signal: AbortSignal): Promise<void> {
    const failed = new Set<string>();
    while (!signal.aborted) {
      const account = deps.account(accountId);
      if (!account?.connected || account.agentId === null) return;
      db.write((tx) => {
        const gone = inbox.expired(tx, accountId, clock.now());
        if (gone > 0) deps.lost(tx, accountId);
      });
      const row = inbox.next(db, accountId, failed);
      if (!row) break;
      try {
        await handle(account, row.message, signal);
      } catch (error) {
        const { code } = asKodaError(error);
        failed.add(row.id);
        const elsewhere = signal.aborted || ELSEWHERE.test(code);
        if (elsewhere && db.conn.open) inbox.count(db, accountId, row.id, -1);
        if (!signal.aborted) deps.logger.warn('chat message not delivered', { code });
      }
    }
    if (failed.size > 0 && !signal.aborted) {
      const cancel = clock.setTimer(RETRY, () => {
        signal.removeEventListener('abort', cancel);
        pump(accountId, signal);
      });
      signal.addEventListener('abort', cancel, { once: true });
    }
  }

  const again = new Set<string>();
  /** One message at a time for each account, in the order of the vendor. */
  function pump(accountId: string, signal: AbortSignal): void {
    if (signal.aborted) return;
    if (working.has(accountId)) {
      again.add(accountId);
      return;
    }
    const running = work(accountId, signal)
      .catch((error: unknown) =>
        deps.logger.error('chat inbox stopped', { code: asKodaError(error).code }),
      )
      .finally(() => {
        working.delete(accountId);
        if (again.delete(accountId)) pump(accountId, signal);
      });
    working.set(accountId, running);
  }

  return {
    pump,
    /** In one transaction with the positions, so nothing is read twice or left out. */
    receive(
      accountId: string,
      messages: readonly ChatMessage[],
      cursors: readonly Cursor[],
      outer?: WriteTx,
    ): void {
      const store = (tx: WriteTx) => {
        const account = deps.account(accountId);
        // An account without an agent answers nobody, and a lost credential ends its transport.
        if (!account?.connected || account.agentId === null) return;
        for (const message of messages) {
          // An id that no thread key can hold would stop every message after it.
          if (!IdsSchema.safeParse(message).success) continue;
          const text = message.text.slice(0, TEXT_MAX);
          accept(tx, account, { ...message, text, senderName: nameOf(message) });
        }
        for (const cursor of cursors) writeCursor(tx, accountId, cursor);
        if (messages.length > 0) tx.afterCommit(() => deps.accepted(accountId));
      };
      if (outer) store(outer);
      else db.write(store);
    },
    idle: async () => void (await Promise.all(working.values())),
  };
}

export type Inbound = ReturnType<typeof createInbound>;

import type { WriteTx } from '../../db';
import { asKodaError } from '../../kernel';
import type { Pairing } from './pairing';
import type { BridgesDeps, ReplyTarget, Transport } from './ports';
import { finalReply, fileParts, HELD, textParts, type ReplyRow } from './replies';
import { readSettings, templateOf } from './settings';

/** The final reply of a run goes back to the chat and the sender of its message (§5.14 rule 8). */

const RETRY = 30_000;
const KEPT = 7 * 24 * 3_600_000;

/** What the inbox says of a reply that needs a person. */
export type ReplyTrouble = 'uncertain' | 'held' | 'refused';

/** How long the vendor asked the account to wait. */
function told(error: unknown): number | null {
  const { code, messageRef } = asKodaError(error);
  if (code !== 'rpc.rate_limited') return null;
  return Number(messageRef.params?.['seconds'] ?? 0) * 1_000 || null;
}

interface OutboundDeps extends Pick<
  BridgesDeps,
  'db' | 'clock' | 'logger' | 'attachments' | 'replyFiles' | 'engagedAt'
> {
  pairing: Pairing;
  /** The transport while it can send. */
  ready(accountId: string): Transport | undefined;
  rejected(accountId: string): void;
  tell(tx: WriteTx, row: ReplyRow, trouble: ReplyTrouble): void;
}

export function createOutbound(deps: OutboundDeps) {
  const { db, clock } = deps;
  const working = new Map<string, Promise<void>>();
  const again = new Set<string>();
  /** Until when an account sends nothing, because the vendor or the network said so. */
  const resting = new Map<string, { until: number; timers: number }>();
  const rests = (accountId: string) => (resting.get(accountId)?.until ?? 0) > clock.now();

  function mark(row: ReplyRow, state: ReplyRow['state'], parts = row.sent_parts): void {
    db.write((tx) =>
      tx.conn
        .prepare('update bridge_replies set state = ?, sent_parts = ? where run_id = ?')
        .run(state, parts, row.run_id),
    );
    row.state = state;
    row.sent_parts = parts;
  }
  const finish = (row: ReplyRow, trouble?: ReplyTrouble) =>
    db.write((tx) => {
      tx.conn.prepare('delete from bridge_replies where run_id = ?').run(row.run_id);
      if (trouble) deps.tell(tx, row, trouble);
    });
  const settle = (row: ReplyRow, state: 'held' | 'uncertain', parts?: number) => {
    mark(row, state, parts);
    db.write((tx) => deps.tell(tx, row, state));
  };

  /** Marked before the request: after a kill nobody knows whether the vendor has it. */
  async function step<T>(row: ReplyRow, call: () => Promise<T>): Promise<T> {
    mark(row, 'sending');
    return call();
  }

  function windowClosed(row: ReplyRow, transport: Transport): boolean {
    if (!transport.template) return false;
    const wrote = db.conn
      .prepare(
        `select last_message_at from bridge_chats
          where account_id = ? and chat_id = ? and external_user_id = ?`,
      )
      .pluck()
      .get(row.account_id, row.chat_id, row.external_user_id) as number | null | undefined;
    return (wrote ?? 0) + transport.template.windowMs <= clock.now();
  }

  async function byTemplate(
    row: ReplyRow,
    target: ReplyTarget,
    transport: Transport,
    texts: readonly string[],
    more: boolean,
    signal: AbortSignal,
  ): Promise<void> {
    const chosen = templateOf(readSettings(db.conn, row.account_id));
    const { template } = transport;
    const sent =
      chosen && template
        ? await step(row, () => template.send(target, chosen, texts.join('\n'), signal))
        : null;
    if (sent === 'whole' && !more) finish(row);
    // The person has the start of it, or all of its words. The rest follows once they write again.
    else if (sent !== null) mark(row, 'held', HELD + (sent === 'whole' ? texts.length : 0));
    else settle(row, 'held', 0);
  }

  async function send(row: ReplyRow, transport: Transport, signal: AbortSignal): Promise<void> {
    const { account_id: accountId, chat_id: chatId, external_user_id: senderId } = row;
    if (!deps.pairing.get(accountId, senderId)) return finish(row);
    const reply = finalReply(db, row.message_id);
    if (!reply) return finish(row);
    const target = { chatId, senderId, messageId: row.reply_to };
    const { files, names } = fileParts(deps.replyFiles(row.run_id, row.message_id), transport);
    const texts = textParts([reply, ...names].join('\n\n'), transport);
    if (windowClosed(row, transport))
      return byTemplate(row, target, transport, texts, files.length > 0, signal);
    const parts = [
      ...texts.map((text) => () => transport.send(target, text, signal)),
      ...files.map(
        (file) => () =>
          deps.attachments.send({
            blobId: file.blobId,
            maxBytes: transport.fileLimit(file.mime),
            createdInRun: () => file.createdInRun,
            approved: () => Promise.resolve(false),
            send: (stream) => transport.sendFile(target, { ...file, stream }, signal),
          }),
      ),
    ];
    for (const part of parts.slice(row.sent_parts)) {
      signal.throwIfAborted();
      await step(row, part);
      mark(row, 'queued', row.sent_parts + 1);
    }
    finish(row);
  }

  /** The time to wait before the account may send again, or null to go on with the next reply. */
  function failed(row: ReplyRow, error: unknown, signal: AbortSignal): number | null {
    const { code } = asKodaError(error);
    deps.logger.warn('chat reply not sent', { code });
    if (code === 'run.outcome_unknown') {
      settle(row, 'uncertain');
      return null;
    }
    if (code === 'integrations.whatsapp_template_required') {
      settle(row, 'held', 0);
      return null;
    }
    const waits: Partial<Record<typeof code, number>> = {
      'rpc.rate_limited': told(error) ?? RETRY,
      'net.unreachable': RETRY,
      'net.timeout': RETRY,
      'rpc.cancelled': RETRY,
      'vault.locked': RETRY,
      'integrations.account_expired': RETRY,
    };
    const wait = signal.aborted ? RETRY : waits[code];
    if (wait === undefined) {
      finish(row, 'refused');
      return null;
    }
    // Nothing left this computer, or the vendor said no.
    mark(row, 'queued');
    if (code === 'integrations.account_expired') deps.rejected(row.account_id);
    return wait;
  }

  const waiting = (accountId: string) =>
    db.conn
      .prepare<[string], ReplyRow>(
        `select * from bridge_replies where account_id = ? and state = 'queued'
          order by created_at, rowid limit 1`,
      )
      .get(accountId);

  async function work(accountId: string, signal: AbortSignal): Promise<void> {
    sweep(accountId);
    while (!signal.aborted && deps.engagedAt() === null) {
      const transport = deps.ready(accountId);
      const row = transport && waiting(accountId);
      if (!transport || !row) return;
      try {
        await send(row, transport, signal);
      } catch (error) {
        if (!db.conn.open) return;
        const wait = failed(row, error, signal);
        if (wait === null) continue;
        if (signal.aborted) return;
        rest(accountId, wait, signal);
        return;
      }
    }
  }

  function rest(accountId: string, wait: number, signal: AbortSignal): void {
    const pause = resting.get(accountId) ?? { until: 0, timers: 0 };
    pause.until = Math.max(pause.until, clock.now() + wait);
    pause.timers += 1;
    resting.set(accountId, pause);
    const end = () => {
      stop();
      signal.removeEventListener('abort', end);
      pause.timers -= 1;
      // It was told to wait again in the meantime. The last timer ends the wait, not the wall
      // clock: that can be a little behind the timer, or set back (R4737).
      if (pause.timers > 0) return pump(accountId, signal);
      resting.delete(accountId);
      pump(accountId, signal);
    };
    const stop = clock.setTimer(wait, end);
    signal.addEventListener('abort', end, { once: true });
  }

  const sweep = (accountId: string) =>
    db.write((tx) =>
      tx.conn
        .prepare(
          `delete from bridge_replies
            where account_id = ? and state in ('held', 'uncertain') and created_at <= ?`,
        )
        .run(accountId, clock.now() - KEPT),
    );

  function pump(accountId: string, signal: AbortSignal): void {
    if (signal.aborted || rests(accountId)) return;
    if (working.has(accountId)) {
      again.add(accountId);
      return;
    }
    const running = work(accountId, signal)
      .catch((error: unknown) =>
        deps.logger.error('chat replies stopped', { code: asKodaError(error).code }),
      )
      .finally(() => {
        working.delete(accountId);
        if (again.delete(accountId)) pump(accountId, signal);
      });
    working.set(accountId, running);
  }

  return {
    pump,
    /** Nothing at all is sent while the account was told to wait (R4310). */
    rests,
    /** Something else than a reply was sent too fast. */
    slow(accountId: string, error: unknown, signal: AbortSignal): void {
      const wait = told(error);
      if (wait !== null && !signal.aborted) rest(accountId, wait, signal);
    },
    /** Sends that the last Core did not see the end of. */
    recover(): void {
      const cut = db.conn
        .prepare<[], ReplyRow>("select * from bridge_replies where state = 'sending'")
        .all();
      for (const row of cut) settle(row, 'uncertain');
    },
    /** A template was chosen: it answers what was held before the person got anything. */
    release(tx: WriteTx, accountId: string): void {
      tx.conn
        .prepare(
          `update bridge_replies set state = 'queued'
            where account_id = ? and state = 'held' and sent_parts = 0`,
        )
        .run(accountId);
    },
    idle: async () => void (await Promise.all(working.values())),
  };
}

export type Outbound = ReturnType<typeof createOutbound>;

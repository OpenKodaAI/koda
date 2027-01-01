import type { SendInput } from '@koda/contracts/rpc/sessions';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import {
  chosenBy,
  LISTENING,
  listeningPrompt,
  namedIn,
  type Heard,
  type Listener,
} from '../prompts/listening';
import type { EngineCtx } from '../runs/context';
import { answerWith } from './answerers';
import type { ChannelsDeps, Routed } from './ports';

/**
 * Every member reads a message that names nobody, and the ones it concerns answer (L19 §5.1.1).
 * One short call decides that for all of them. The run of the lead is queued with the message and
 * waits for the decision, so a call that fails, or a Core that ends, leaves the lead to answer.
 * Nothing about it is stored.
 */

/** The person waits for the first word, so the lead answers when nothing was decided by then. */
export const LISTENING_MS = 15_000;
const RECENT = 6;

export function createListening(
  ctx: EngineCtx,
  deps: Pick<ChannelsDeps, 'listen' | 'listens' | 'redact'>,
) {
  const open = new Map<string, AbortController>();

  const listenersOf = (db: Pick<WriteTx, 'conn'>, conversationId: string): Listener[] =>
    (
      db.conn
        .prepare(
          `select a.id, a.name, a.role, a.description, m.role = 'lead' as lead
             from conversation_members m join agents a on a.id = m.agent_id
            where m.conversation_id = ? order by m.position, m.joined_at, m.agent_id`,
        )
        .all(conversationId) as (Omit<Listener, 'lead'> & { lead: number })[]
    )
      .map((row) => ({ ...row, lead: row.lead === 1 }))
      // A paused member would hold the queue until somebody wakes it.
      .filter((row) => row.lead || ctx.agents.get(row.id)?.state === 'active');

  const recentOf = (tx: WriteTx, conversationId: string, messageId: string): Heard['recent'] =>
    (
      tx.conn
        .prepare(
          `select coalesce(a.name, 'Person') as "from", m.text from messages m
             left join agents a on a.id = m.author_agent_id
            where m.conversation_id = @conversationId and m.branch = 'current'
              and m.status in ('complete', 'stopped') and m.author_kind <> 'system' and m.text <> ''
              and m.ord < (select ord from messages where id = @messageId)
            order by m.ord desc limit ${String(RECENT)}`,
        )
        .all({ conversationId, messageId }) as { from: string; text: string }[]
    ).reverse();

  async function decide(heard: Heard, runId: string, signal: AbortSignal): Promise<string[]> {
    try {
      const prompt = deps.redact?.(listeningPrompt(heard)) ?? listeningPrompt(heard);
      const answer = await deps.listen?.({ runId, system: LISTENING, prompt, signal });
      if (typeof answer === 'string') return chosenBy(answer, heard.listeners);
    } catch (error) {
      if (!signal.aborted) ctx.logger?.warn('no decision on who answers', { runId, error });
    }
    // Nobody could be asked. A member that the message calls by its name still hears it.
    return namedIn(heard.text, heard.listeners);
  }

  return {
    /** Before anything is written: whether the members are asked about this message. */
    applies(
      tx: WriteTx,
      conversationId: string,
      input: Pick<SendInput, 'text'>,
      routed: Routed,
    ): boolean {
      if (routed.mode !== 'routed' || !deps.listen || deps.listens?.() === false) return false;
      const text = input.text.trim();
      // A command is for one agent, and a file alone says nothing to choose by.
      if (text === '' || text.startsWith('/')) return false;
      return listenersOf(tx, conversationId).some((who) => !who.lead);
    },
    start(
      tx: WriteTx,
      about: {
        conversationId: string;
        messageId: string;
        runId: string;
        text: string;
        principal: Principal;
      },
    ): void {
      const { conversationId, messageId, runId, text } = about;
      const heard: Heard = {
        listeners: listenersOf(tx, conversationId),
        recent: recentOf(tx, conversationId, messageId),
        text,
      };
      tx.afterCommit(() => {
        const cut = new AbortController();
        open.set(runId, cut);
        const late = ctx.clock.setTimer(LISTENING_MS, () => cut.abort('timeout'));
        const stopped = new Promise<string[]>((resolve) =>
          cut.signal.addEventListener('abort', () => resolve(namedIn(text, heard.listeners))),
        );
        void Promise.race([decide(heard, runId, cut.signal), stopped])
          .then((ids) => {
            if (open.get(runId) !== cut || !ctx.db.conn.open) return;
            ctx.db.write((next) => answerWith(ctx, next, { ...about, agentIds: ids }));
          })
          .catch((error: unknown) => ctx.logger?.warn('answers not queued', { runId, error }))
          .finally(() => {
            late();
            if (open.get(runId) !== cut) return;
            open.delete(runId);
            ctx.poke();
          });
      });
    },
    /** The run waits until it is known who answers. */
    waits: (runId: string) => open.has(runId),
    /** The run was stopped or removed meanwhile. */
    end(runId: string): void {
      const cut = open.get(runId);
      open.delete(runId);
      cut?.abort('ended');
    },
  };
}

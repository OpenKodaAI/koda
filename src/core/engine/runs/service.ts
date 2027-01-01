import { ConversationIdSchema, ConversationSchema } from '@koda/contracts/entities/conversation';
import type { SessionCursor } from '@koda/contracts/entities/message';
import type { Principal } from '@koda/contracts/principal';
import type { SendInput } from '@koda/contracts/rpc/sessions';
import { KodaError } from '../../kernel';
import { exportConversation } from '../messages/export';
import { actorOf, deleteMessage, react } from '../messages/features';
import { searchMessages } from '../messages/search';
import { aroundMessage, listMessages, messageVersions } from '../messages/queries';
import { clearSession, rebuildProjection } from '../sessions/maintenance';
import { fork } from '../sessions/fork';
import { rewind, type RewindInput } from '../sessions/rewind';
import { listSessions } from '../sessions/sessions';
import { prepareSwitch, switchModel, type SwitchModelInput } from '../sessions/switch-model';
import { continueOnHost, controlOnHost, reactOnHost } from '../mirror/commands';
import { steerOnHost } from '../mirror/steer';
import { sessionEvents, type EventsCredit } from '../streams/events-stream';
import type { EngineCore } from './module';
import { afterSend, sendIn } from '../queue/send';
import { retry } from './retry';
import { NON_TERMINAL_SQL, requireRun, toRunView, type RunRow } from './rows';

/**
 * The RPC face of the sessions and runs core (L06 §3.1–§3.3), shaped as `api`'s
 * `SessionsFacade`. `readConversation` maps a conversation row to the contract (the conversations
 * service owns that mapping).
 */
export function createSessionsService(core: EngineCore, readConversation: (id: string) => unknown) {
  const { ctx } = core;
  const conversation = (id: string) => {
    const parsed = ConversationSchema.safeParse(readConversation(id));
    if (!parsed.success) throw new KodaError('conversation.not_found', { params: { id } });
    return parsed.data;
  };
  const runView = (id: string) => toRunView(ctx.db, requireRun(ctx.db, id));

  return {
    messagesList: (input: {
      conversationId: string;
      sessionId?: string | undefined;
      before?: number | undefined;
      limit: number;
    }) => listMessages(ctx, input),
    messagesAround: (input: {
      conversationId: string;
      messageId: string;
      before: number;
      after: number;
    }) => aroundMessage(ctx, input),
    messagesSearch: (input: { conversationId: string; q: string; cursor?: string | undefined }) =>
      searchMessages(ctx, input),
    messagesVersions: (messageId: string) => messageVersions(ctx, messageId),
    messagesReact: (
      input: { messageId: string; emoji: string; on: boolean },
      principal: Principal,
    ) => reactOnHost(ctx, input, actorOf(principal)) ?? react(ctx, input, actorOf(principal)),
    messagesDelete: (messageId: string, principal: Principal) =>
      deleteMessage(ctx, messageId, principal, (runId, tx) =>
        core.transitions.apply(runId, 'stop', principal, {}, tx),
      ),
    sessionsList: (conversationId: string) => listSessions(ctx, conversationId),
    async send(input: SendInput, principal: Principal) {
      const { changeSeq, ...value } =
        (await steerOnHost(ctx, input, principal)) ?? core.send(input, principal);
      return { value, changeSeq };
    },
    clear: (conversationId: string, principal: Principal) =>
      clearSession(ctx, conversationId, principal),
    rewind: (input: RewindInput, principal: Principal) => rewind(ctx, input, principal),
    rebuildProjection: (sessionId: string | undefined) => rebuildProjection(ctx, sessionId),
    events: (input: {
      conversationId: string;
      after?: SessionCursor | undefined;
      signal: AbortSignal;
      credit?: EventsCredit | undefined;
    }) => sessionEvents(ctx, input),
    runGet: runView,
    runsListActive(input: { agentId?: string | undefined; cursor?: string | undefined }) {
      const after = input.cursor ?? '';
      const rows = ctx.db.conn
        .prepare(
          `select * from runs where status in ${NON_TERMINAL_SQL}
             and (? is null or agent_id = ?) and id > ? order by id limit 101`,
        )
        .all(input.agentId ?? null, input.agentId ?? null, after) as RunRow[];
      const page = rows.slice(0, 100);
      return {
        items: page.map((row) => toRunView(ctx.db, row)),
        nextCursor: rows.length > 100 ? (page.at(-1)?.id ?? null) : null,
      };
    },
    liveFacts: (agentId: string) => core.liveFacts.forAgent(agentId),
    stop: (input: { runId: string } | { conversationId: string }, principal: Principal) =>
      core.commands.stop(input, principal),
    pause: (runId: string, principal: Principal) =>
      controlOnHost(ctx, runId, 'pause', principal) ?? core.commands.pause(runId, principal),
    resume: (runId: string, principal: Principal) =>
      controlOnHost(ctx, runId, 'resume', principal) ?? core.commands.resume(runId, principal),
    promote: (runId: string, principal: Principal) =>
      controlOnHost(ctx, runId, 'promote', principal) ?? core.commands.promote(runId, principal),
    removeQueued: (runId: string, principal: Principal) =>
      core.commands.removeQueued(runId, principal),
    retry: (input: { messageId: string } | { runId: string }, principal: Principal) =>
      retry(ctx, input, principal, {
        inTx: (tx, conversationId, text, by) =>
          sendIn(
            ctx,
            core.transitions,
            tx,
            {
              conversationId: ConversationIdSchema.parse(conversationId),
              text,
              uploadIds: [],
              delivery: 'queue',
            },
            by,
            'rewind',
          ),
        after: (result) => afterSend(ctx, () => core.scheduler.pass(), result),
      }),
    continueQueue: (conversationId: string, principal: Principal) =>
      continueOnHost(ctx, conversationId) ?? core.commands.continueQueue(conversationId, principal),
    async fork(input: { fromMessageId: string; title?: string | undefined }, principal: Principal) {
      const done = await fork(ctx, input, principal);
      return { value: conversation(done.conversationId), changeSeq: done.changeSeq };
    },
    switchModel(input: SwitchModelInput, principal: Principal) {
      return prepareSwitch(ctx, input, principal, (change) => {
        const done = switchModel(ctx, core.transitions, input, principal, change);
        return {
          value: { conversation: conversation(input.id), handoff: done.handoff },
          changeSeq: done.changeSeq,
        };
      });
    },
    exportMarkdown: (id: string, _principal: Principal) => exportConversation(ctx, id),
  };
}

export type SessionsService = ReturnType<typeof createSessionsService>;

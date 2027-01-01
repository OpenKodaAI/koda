import type * as z from 'zod';
import type { SessionCursor } from '@koda/contracts/entities/message';
import type { SessionStreamItem } from '@koda/contracts/entities/session-events';
import type { Principal } from '@koda/contracts/principal';
import type { KodaInputs, KodaOutputs } from '@koda/contracts/rpc';
import type {
  ListMessagesInputSchema,
  RewindInputSchema,
  SendInputSchema,
} from '@koda/contracts/rpc/sessions';
import type { SwitchModelInputSchema } from '@koda/contracts/rpc/runs';
import type { StreamCredit } from '../ports';
import { notImplemented, type Implementer, type MaybePromise } from './shared';

type Msg = KodaOutputs['messages'];
type Ses = KodaOutputs['sessions'];
type Runs = KodaOutputs['runs'];
type Cnv = KodaOutputs['conversations'];
type In = KodaInputs;

/**
 * Package S (L06 M3): `messages.*`, `sessions.*`, `runs.*`, `queue.continue` and the M3
 * conversation commands (`fork`, `switchModel`, `export`), served by `core/engine`'s sessions and
 * runs core through this facade. Without it (a router built for a test) every handler stays the
 * `rpc.not_found` stub.
 */
export interface SessionsFacade {
  messagesList(input: z.output<typeof ListMessagesInputSchema>): MaybePromise<Msg['list']>;
  messagesAround(
    input: In['messages']['around'] & { before: number; after: number },
  ): MaybePromise<Msg['around']>;
  messagesSearch(input: In['messages']['search']): MaybePromise<Msg['search']>;
  messagesVersions(messageId: string): MaybePromise<Msg['versions']>;
  messagesReact(input: In['messages']['react'], principal: Principal): MaybePromise<Msg['react']>;
  messagesDelete(messageId: string, principal: Principal): MaybePromise<Msg['delete']>;
  sessionsList(conversationId: string): MaybePromise<Ses['list']>;
  send(input: z.output<typeof SendInputSchema>, principal: Principal): MaybePromise<Ses['send']>;
  clear(conversationId: string, principal: Principal): MaybePromise<Ses['clear']>;
  rewind(
    input: z.output<typeof RewindInputSchema>,
    principal: Principal,
  ): MaybePromise<Ses['rewind']>;
  rebuildProjection(sessionId: string | undefined): MaybePromise<Ses['rebuildProjection']>;
  events(input: {
    conversationId: string;
    after?: SessionCursor | undefined;
    signal: AbortSignal;
    credit?: StreamCredit | undefined;
  }): AsyncGenerator<SessionStreamItem>;
  runGet(id: string): MaybePromise<Runs['get']>;
  runsListActive(input: In['runs']['listActive']): MaybePromise<Runs['listActive']>;
  liveFacts(agentId: string): MaybePromise<Runs['liveFacts']>;
  stop(
    input: { runId: string } | { conversationId: string },
    principal: Principal,
  ): MaybePromise<Runs['stop']>;
  pause(runId: string, principal: Principal): MaybePromise<Runs['pause']>;
  resume(runId: string, principal: Principal): MaybePromise<Runs['resume']>;
  promote(runId: string, principal: Principal): MaybePromise<Runs['promote']>;
  removeQueued(runId: string, principal: Principal): MaybePromise<Runs['removeQueued']>;
  retry(
    input: { messageId: string } | { runId: string },
    principal: Principal,
  ): MaybePromise<Runs['retry']>;
  continueQueue(
    conversationId: string,
    principal: Principal,
  ): MaybePromise<KodaOutputs['queue']['continue']>;
  fork(input: In['conversations']['fork'], principal: Principal): MaybePromise<Cnv['fork']>;
  switchModel(
    input: z.output<typeof SwitchModelInputSchema>,
    principal: Principal,
  ): MaybePromise<Cnv['switchModel']>;
  exportMarkdown(id: string, principal: Principal): MaybePromise<Cnv['export']>;
}

export function sessionsRoutes(os: Implementer, sessions?: SessionsFacade) {
  const f = sessions;
  if (!f) return stubs(os);
  return {
    messages: {
      list: os.messages.list.handler(({ input }) => f.messagesList(input)),
      around: os.messages.around.handler(({ input }) => f.messagesAround(input)),
      search: os.messages.search.handler(({ input }) => f.messagesSearch(input)),
      versions: os.messages.versions.handler(({ input }) => f.messagesVersions(input.messageId)),
      react: os.messages.react.handler(({ input, context }) =>
        f.messagesReact(input, context.principal),
      ),
      delete: os.messages.delete.handler(({ input, context }) =>
        f.messagesDelete(input.messageId, context.principal),
      ),
    },
    sessions: {
      list: os.sessions.list.handler(({ input }) => f.sessionsList(input.conversationId)),
      send: os.sessions.send.handler(({ input, context }) => f.send(input, context.principal)),
      clear: os.sessions.clear.handler(({ input, context }) =>
        f.clear(input.conversationId, context.principal),
      ),
      rewind: os.sessions.rewind.handler(({ input, context }) =>
        f.rewind(input, context.principal),
      ),
      rebuildProjection: os.sessions.rebuildProjection.handler(({ input }) =>
        f.rebuildProjection(input.sessionId),
      ),
      events: os.sessions.events.handler(({ input, context, signal }) =>
        f.events({
          conversationId: input.conversationId,
          after: input.after,
          signal: context.stream?.signal ?? signal ?? new AbortController().signal,
          credit: context.stream?.credit,
        }),
      ),
    },
    runs: {
      get: os.runs.get.handler(({ input }) => f.runGet(input.id)),
      listActive: os.runs.listActive.handler(({ input }) => f.runsListActive(input)),
      liveFacts: os.runs.liveFacts.handler(({ input }) => f.liveFacts(input.agentId)),
      stop: os.runs.stop.handler(({ input, context }) => f.stop(input, context.principal)),
      pause: os.runs.pause.handler(({ input, context }) => f.pause(input.runId, context.principal)),
      resume: os.runs.resume.handler(({ input, context }) =>
        f.resume(input.runId, context.principal),
      ),
      promote: os.runs.promote.handler(({ input, context }) =>
        f.promote(input.runId, context.principal),
      ),
      removeQueued: os.runs.removeQueued.handler(({ input, context }) =>
        f.removeQueued(input.runId, context.principal),
      ),
      retry: os.runs.retry.handler(({ input, context }) => f.retry(input, context.principal)),
    },
    queue: {
      continue: os.queue.continue.handler(({ input, context }) =>
        f.continueQueue(input.conversationId, context.principal),
      ),
    },
    /** Merged into `conversations` by `router.ts`. */
    conversations: {
      fork: os.conversations.fork.handler(({ input, context }) => f.fork(input, context.principal)),
      switchModel: os.conversations.switchModel.handler(({ input, context }) =>
        f.switchModel(input, context.principal),
      ),
      export: os.conversations.export.handler(({ input, context }) =>
        f.exportMarkdown(input.id, context.principal),
      ),
    },
  };
}

function stubs(os: Implementer) {
  return {
    messages: {
      list: os.messages.list.handler(notImplemented('messages.list')),
      around: os.messages.around.handler(notImplemented('messages.around')),
      search: os.messages.search.handler(notImplemented('messages.search')),
      versions: os.messages.versions.handler(notImplemented('messages.versions')),
      react: os.messages.react.handler(notImplemented('messages.react')),
      delete: os.messages.delete.handler(notImplemented('messages.delete')),
    },
    sessions: {
      list: os.sessions.list.handler(notImplemented('sessions.list')),
      send: os.sessions.send.handler(notImplemented('sessions.send')),
      clear: os.sessions.clear.handler(notImplemented('sessions.clear')),
      rewind: os.sessions.rewind.handler(notImplemented('sessions.rewind')),
      rebuildProjection: os.sessions.rebuildProjection.handler(
        notImplemented('sessions.rebuildProjection'),
      ),
      events: os.sessions.events.handler(notImplemented('sessions.events')),
    },
    runs: {
      get: os.runs.get.handler(notImplemented('runs.get')),
      listActive: os.runs.listActive.handler(notImplemented('runs.listActive')),
      liveFacts: os.runs.liveFacts.handler(notImplemented('runs.liveFacts')),
      stop: os.runs.stop.handler(notImplemented('runs.stop')),
      pause: os.runs.pause.handler(notImplemented('runs.pause')),
      resume: os.runs.resume.handler(notImplemented('runs.resume')),
      promote: os.runs.promote.handler(notImplemented('runs.promote')),
      removeQueued: os.runs.removeQueued.handler(notImplemented('runs.removeQueued')),
      retry: os.runs.retry.handler(notImplemented('runs.retry')),
    },
    queue: {
      continue: os.queue.continue.handler(notImplemented('queue.continue')),
    },
    conversations: {
      fork: os.conversations.fork.handler(notImplemented('conversations.fork')),
      switchModel: os.conversations.switchModel.handler(
        notImplemented('conversations.switchModel'),
      ),
      export: os.conversations.export.handler(notImplemented('conversations.export')),
    },
  };
}

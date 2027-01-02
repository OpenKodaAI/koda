import * as z from 'zod';
import { KodaError } from '../../kernel';
import type { SearchSource } from '../../search/ports';
import type { ConversationsService } from '../ports';
import { createContext, type ConversationRuns, type ConversationsDeps } from './context';
import { createConversation, openDm } from './create';
import { listConversations } from './list';
import { conversationSearchSource } from './search-source';
import { PURGE_JOB_KIND, archive, deleteDms, finish, purgeExpired, remove, reopen } from './status';
import { agentRenamed } from './renamed';
import { toConversation } from './rows';
import { markRead, markUnread, updateAccessRow, updateConversation } from './update';

const PurgePayloadSchema = z.object({ conversationId: z.string().max(64) });

export interface ConversationsModule {
  service: ConversationsService;
  /** L06's search source (L06 §5.19), for the search registry. */
  searchSource: SearchSource;
  /** Attaches the run side (package S): `conversations.get` runs, busy and `force`. */
  attachRuns(port: ConversationRuns): void;
}

/**
 * Builds the conversations part of the engine (L06 M1 subset): the RPC service, the internal
 * `Conversations` port (same object) and the search source; registers the purge job handler.
 */
export function createConversations(deps: ConversationsDeps): ConversationsModule {
  const ctx = createContext(deps);
  deps.jobs.register(PURGE_JOB_KIND, (payload) => {
    const parsed = PurgePayloadSchema.safeParse(payload);
    if (parsed.success) purgeExpired(ctx, parsed.data.conversationId);
  });

  const service: ConversationsService = {
    openDm: (agentId, tx, principal) =>
      openDm(ctx, agentId, tx, principal === undefined ? {} : { principal }),
    deleteDms: (agentId, principal) => deleteDms(ctx, agentId, principal ?? 'system'),
    agentRenamed: (agent, tx) => agentRenamed(ctx, tx, agent),
    create: (input, tx) => createConversation(ctx, input, tx),
    get(id) {
      const row = ctx.find(id);
      return row ? toConversation(row) : undefined;
    },
    list: (input) => listConversations(ctx, input),
    detail: (id) => ({
      conversation: toConversation(ctx.require(id)),
      runs: ctx.runs.port?.nonTerminal(id) ?? [],
    }),
    createFromRpc(input, principal) {
      if (input.kind === 'channel') {
        throw new KodaError('conversation.kind_unsupported', { params: { kind: input.kind } });
      }
      const value = createConversation(
        ctx,
        {
          kind: input.kind,
          agentIds: input.agentIds,
          ...(input.leadAgentId === undefined ? {} : { leadAgentId: input.leadAgentId }),
          ...(input.title === undefined ? {} : { title: input.title }),
          ...(input.worktreeId === undefined ? {} : { worktreeId: input.worktreeId }),
          hostId: input.hostId,
        },
        undefined,
        principal,
      );
      return { value, changeSeq: deps.feed.head() };
    },
    update: (input, _principal, tx) => updateConversation(ctx, input, tx),
    markRead: (input) => markRead(ctx, input),
    markUnread: (id) => markUnread(ctx, id),
    finish: (input, principal) => finish(ctx, input, principal),
    archive: (input, principal) => archive(ctx, input, principal),
    reopen: (input, principal) => reopen(ctx, input, principal),
    remove: (id, principal) => remove(ctx, id, principal),
    updateAccessRow: (id) => updateAccessRow(ctx, id),
    purgeExpired: () => purgeExpired(ctx),
  };
  return {
    service,
    searchSource: conversationSearchSource(ctx),
    attachRuns(port) {
      ctx.runs.port = port;
    },
  };
}

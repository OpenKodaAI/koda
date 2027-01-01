import { oc } from '@orpc/contract';
import * as z from 'zod';
import { SlashCommandSchema } from '../entities/context';
import { ConversationIdSchema } from '../entities/conversation';
import { defineTopics, type ProcedureMeta } from '../procedure-meta';
import { entityTopic } from '../topics';

/**
 * L07 §3 at M3: only `chat.slashCommands`. At M3 `/compact` is absent and `/clear` maps to
 * `sessions.clear`; `context.usage`, `context.compact` and the other L07 queries are M4.
 * Errors: `conversation.not_found`.
 */
export const slashCommands = oc
  .input(z.strictObject({ conversationId: ConversationIdSchema }))
  .output(z.array(SlashCommandSchema).max(1_000));

export const contextContract = { chat: { slashCommands } };

export const contextMeta = {
  'chat.slashCommands': {
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.4',
    topics: defineTopics<{ conversationId?: unknown }>((input) =>
      typeof input.conversationId === 'string' && input.conversationId.startsWith('cnv_')
        ? [entityTopic('conversation', input.conversationId), 'tools', 'skills', 'agents']
        : ['conversations', 'tools', 'skills', 'agents'],
    ),
  },
} as const satisfies Record<string, ProcedureMeta>;

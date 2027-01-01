import { defineTopics, type ProcedureMeta } from './procedure-meta';
import { entityTopic } from './topics';
import type { channelsContract, workersContract } from './rpc/channels';
import type { notificationsContract } from './rpc/notifications';

/**
 * Metadata of `channels.*`, `workers.*`, `notifications.*` and the two M7 searches (L19 §3.1, §3.2,
 * L25 §3.1, §3.2, L01 §3.2). Zod-free.
 */

const version = { since: '0.8', sensitive: false } as const;
const query = { ...version, kind: 'query', access: 'remote-allowed', scope: 'read' } as const;
const local = { ...version, kind: 'command', access: 'local-only', maxInputBytes: 4_096 } as const;
const chat = { ...version, kind: 'command', access: 'remote-allowed', scope: 'chat' } as const;
const conversation = {
  ...query,
  topics: defineTopics<{ conversationId: string }>(({ conversationId }) => [
    entityTopic('conversation', conversationId),
  ]),
};
/** Stopping is never refused for lack of disk or because the Core is leaving (L02 §5.12). */
const stop = {
  ...chat,
  idempotent: true,
  allowedWhileDraining: true,
  allowedAtCriticalDisk: true,
  maxInputBytes: 4_096,
} as const;

type Paths =
  | `channels.${keyof typeof channelsContract}`
  | `workers.${keyof typeof workersContract}`
  | `notifications.${keyof typeof notificationsContract}`
  | 'search.inConversation'
  | 'search.home';

export const teamMeta = {
  'channels.members': conversation,
  'channels.create': chat,
  'channels.addMember': chat,
  'channels.removeMember': chat,
  'channels.setLead': chat,
  'workers.list': conversation,
  'workers.stop': stop,
  /** Carries the user's words to the worker. */
  'workers.continue': { ...chat, sensitive: true },
  'workers.reassign': chat,
  'workers.cancel': stop,
  /** Carries what the user looks for and pieces of messages. */
  'search.inConversation': { ...conversation, heavy: true, sensitive: true, maxInputBytes: 4_096 },
  'search.home': { ...query, topics: () => ['inbox'] },
  'notifications.test': local,
  'notifications.status': { ...query, since: '0.12', topics: () => ['inbox'] },
  'notifications.setPresence': { ...local, idempotent: true },
} as const satisfies Record<Paths, ProcedureMeta>;

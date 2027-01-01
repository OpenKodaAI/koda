import { defineAccessFor, defineTopics, type ProcedureMeta } from './procedure-meta';
import { entityTopic } from './topics';
import type { taskSourcesContract } from './rpc/task-sources';
import type { tasksContract } from './rpc/tasks';
import type { workflowContract } from './rpc/workflow';

/** Metadata of `tasks.*`, `taskSources.*` and `workflow.*` (L17 §3.1–§3.3, L01 §3.2). Zod-free. */

const version = { since: '0.8', sensitive: false } as const;
const query = { ...version, kind: 'query', access: 'remote-allowed', scope: 'read' } as const;
const local = { ...version, kind: 'command', access: 'local-only' } as const;
const manage = { ...version, kind: 'command', access: 'remote-allowed', scope: 'manage' } as const;
const approval = { ...manage, access: 'remote-with-approval' } as const;
const chat = { ...manage, scope: 'chat' } as const;
/** Text of up to 50,000 characters, each at most 4 bytes, and its fields. */
const TEXT_INPUT = 262_144;
/** Stopping is never refused for lack of disk or because the Core is leaving (L02 §5.12). */
const stop = {
  ...chat,
  idempotent: true,
  allowedWhileDraining: true,
  allowedAtCriticalDisk: true,
  maxInputBytes: 4_096,
} as const;

const tasks = { ...query, topics: () => ['tasks'] };
const sources = { ...query, topics: () => ['taskSources'] };
/** Calls a vendor, so it follows the account and has time for a slow answer. */
const vendor = { ...query, topics: () => ['integrations'], timeoutMs: 60_000 };
const network = { ...manage, timeoutMs: 125_000 };

/** The row `tasks.resolveConflict` reads: whether a hold keeps the value from being sent. */
export interface ConflictAccessRow {
  held: boolean;
}
/**
 * Keeping Koda's value sends it. When the user has not released that text yet, this releases it,
 * like `tasks.resolvePush`. Without the row nobody knows, so it asks too.
 */
const conflict = defineAccessFor<{ keep: 'upstream' | 'koda' }, ConflictAccessRow | undefined>(
  ({ keep }, stored) =>
    keep === 'koda' && stored?.held !== false ? 'remote-with-approval' : 'remote-allowed',
);

type Paths =
  | `tasks.${keyof typeof tasksContract}`
  | `taskSources.${keyof typeof taskSourcesContract}`
  | `workflow.${keyof typeof workflowContract}`;

export const workMeta = {
  'tasks.list': tasks,
  'tasks.get': {
    ...query,
    topics: defineTopics<{ id: string }>(({ id }) => [entityTopic('task', id)]),
  },
  'tasks.events': {
    ...query,
    topics: defineTopics<{ taskId: string }>(({ taskId }) => [entityTopic('task', taskId)]),
  },
  'tasks.counts': { ...query, topics: () => ['tasks', 'workflow'] },
  'tasks.byKey': tasks,
  'tasks.searchExternal': { ...vendor, topics: () => ['tasks', 'integrations'] },
  'workflow.get': { ...query, topics: () => ['workflow'] },
  'taskSources.list': sources,
  'taskSources.scopes': vendor,
  'taskSources.preview': vendor,
  'tasks.create': { ...chat, maxInputBytes: TEXT_INPUT },
  'tasks.update': { ...manage, maxInputBytes: TEXT_INPUT },
  'tasks.move': manage,
  'tasks.comment': { ...chat, maxInputBytes: TEXT_INPUT },
  'tasks.addSubtask': manage,
  'tasks.renameSubtask': manage,
  'tasks.toggleSubtask': manage,
  'tasks.removeSubtask': manage,
  'tasks.reorderSubtask': manage,
  'tasks.addLink': manage,
  'tasks.removeLink': manage,
  'tasks.acceptLinkSuggestion': manage,
  'tasks.dismissLinkSuggestion': manage,
  'tasks.start': chat,
  'tasks.stop': stop,
  'tasks.undoTransition': manage,
  'tasks.createBranch': { ...approval, timeoutMs: 125_000 },
  'tasks.importIssue': network,
  'tasks.importExternal': network,
  'tasks.unlinkExternal': manage,
  'tasks.resolvePush': { ...approval, scope: 'approve', maxInputBytes: TEXT_INPUT },
  'tasks.resolveConflict': { ...manage, accessFor: conflict },
  'tasks.rebuildDevelopment': local,
  'taskSources.create': network,
  'taskSources.update': network,
  'taskSources.setTwoWay': local,
  'taskSources.remove': { ...approval, allowedAtCriticalDisk: true },
  'taskSources.syncNow': { ...manage, idempotent: true },
  'workflow.addState': manage,
  'workflow.updateState': manage,
  'workflow.reorderState': manage,
  'workflow.removeState': approval,
  'workflow.addLabel': manage,
  'workflow.updateLabel': manage,
  'workflow.removeLabel': approval,
  'workflow.setRule': manage,
} as const satisfies Record<Paths, ProcedureMeta>;

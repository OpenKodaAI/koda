import * as z from 'zod';
import { AgentIdSchema } from './entities/agent-parts';
import {
  AutomationIdSchema,
  AutomationRunIdSchema,
  AutomationRunStatusSchema,
  HostIdSchema,
  SkipReasonSchema,
} from './entities/automation-runs';
import { EventNameSchema, EventSourceSchema } from './entities/automation-trigger';
import { AuthorSchema, PausedReasonSchema } from './entities/automations';
import { BridgeDropReasonSchema } from './entities/chat-bridge';
import { ConversationIdSchema } from './entities/conversation';
import {
  EventReceiverSchema,
  EventResourceSchema,
  SubscriptionIdSchema,
  SubscriptionStateSchema,
} from './entities/event-sources';
import { AccountIdSchema } from './entities/integrations';
import { CliRuntimeSchema } from './entities/provider';
import { RunIdSchema } from './entities/session';
import { BlobIdSchema } from './entities/storage';
import {
  LinkedSourceSchema,
  OutboxIdSchema,
  TaskConflictFieldSchema,
  TaskHoldReasonSchema,
  TaskSourceIdSchema,
  TaskSourceReasonSchema,
  TaskSourceSchema,
  TaskSourceStateSchema,
  TaskSyncFieldSchema,
  UpstreamIdSchema,
} from './entities/task-sync';
import { TaskEventIdSchema, TaskIdSchema } from './entities/tasks';
import { WorkerIdSchema } from './entities/workers';
import { WorkflowStateIdSchema, WorkflowTriggerSchema } from './entities/workflow';
import { producer } from './event-producer';
import { ErrorCodeSchema } from './schemas/error';

/**
 * Domain events of tasks, automations and teams (L17 §3.5, L18 §2.6, L19 §3.4). A payload names
 * rows; the text of a comment, an event or a webhook body is read from its row or blob, never here.
 */

const tasks = producer('L17 §3.5');
const automations = producer('L18 §3.4');
const hostRuns = producer('L18 §5.13.4');
const subscriptions = producer('L18 §4.5');
const received = producer('L18 §5.7.3');
const polling = producer('L18 §5.7.5');
const teams = producer('L19 §3.4');

const IsoTime = z.iso.datetime();
const Count = z.int().min(0);
const Code = ErrorCodeSchema.max(128);

/** Who did it. An upstream person is only `external`: their name stays in the task's history. */
const actor = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.enum(['user', 'system', 'external']) }),
  z.strictObject({ kind: z.literal('agent'), agentId: AgentIdSchema }),
]);
const task = z.strictObject({ taskId: TaskIdSchema });
const linked = task.extend({ linkId: TaskSourceIdSchema });
const taskChanged = task.extend({ actor });

const automation = z.strictObject({
  automationId: AutomationIdSchema,
  ownerKind: z.enum(['workspace', 'agent']),
});
const authored = automation.extend({
  author: AuthorSchema,
  authorRunId: RunIdSchema.optional(),
});
const automationRun = automation.extend({ automationRunId: AutomationRunIdSchema });
/** Set when the drop comes from a runtime nobody acknowledged for this target (L10 §5.5.1). */
const audience = { runtime: CliRuntimeSchema.optional(), target: z.string().max(128).optional() };

const account = z.strictObject({ source: EventSourceSchema, accountId: AccountIdSchema });
/** An id, an enum or a short string a filter compares; text stays in the blob (L18 §2.6 note 4). */
const FieldValue = z.union([z.string().max(200), z.number(), z.boolean(), z.null()]);

const worker = z.strictObject({
  workerId: WorkerIdSchema,
  runId: RunIdSchema,
  rootRunId: RunIdSchema,
  depth: z.int().min(1).max(16),
  agentId: AgentIdSchema.optional(),
  /** A host started it after its caller had gone on (L19 §5.4). */
  detached: z.boolean().optional(),
});
const member = z.strictObject({ conversationId: ConversationIdSchema, agentId: AgentIdSchema });

export const M7_EVENT_CATALOGUE = {
  'task.created': tasks(true, taskChanged),
  'task.updated': tasks(true, taskChanged),
  'task.status_changed': tasks(
    true,
    taskChanged.extend({
      fromStateId: WorkflowStateIdSchema,
      toStateId: WorkflowStateIdSchema,
      via: z.union([WorkflowTriggerSchema, z.literal('external')]).optional(),
    }),
  ),
  'task.assigned': tasks(
    true,
    taskChanged.extend({ agentId: AgentIdSchema.optional(), startsRun: z.boolean() }),
  ),
  'task.commented': tasks(
    true,
    taskChanged.extend({ eventId: TaskEventIdSchema, mentions: z.array(AgentIdSchema).max(100) }),
  ),
  'task.run_linked': tasks(true, task.extend({ runId: RunIdSchema })),
  'task.routing_failed': tasks(
    true,
    task.extend({ runId: RunIdSchema.optional(), reason: z.string().regex(/^[a-z_.-]{1,64}$/) }),
  ),
  'task.external_linked': tasks(
    true,
    task.extend({
      source: TaskSourceSchema.exclude(['koda']),
      externalRef: UpstreamIdSchema,
      linkId: TaskSourceIdSchema.optional(),
    }),
  ),
  'task.sync_conflict': tasks(
    true,
    linked.extend({ field: TaskConflictFieldSchema, kept: z.enum(['upstream', 'koda']) }),
  ),
  'task.push_pending': tasks(
    true,
    linked.extend({
      outboxId: OutboxIdSchema,
      field: TaskSyncFieldSchema,
      reason: z.enum([...TaskHoldReasonSchema.options, 'send_failed']),
    }),
  ),
  'task.push_resolved': tasks(
    true,
    linked.extend({
      outboxId: OutboxIdSchema,
      outcome: z.enum(['pushed', 'discarded', 'replaced']),
      /** Only when nobody answered for 30 days. */
      expired: z.boolean(),
    }),
  ),
  'task_source.changed': tasks(
    true,
    z.strictObject({
      linkId: TaskSourceIdSchema,
      source: LinkedSourceSchema,
      accountId: AccountIdSchema,
      from: TaskSourceStateSchema,
      to: TaskSourceStateSchema,
      reason: TaskSourceReasonSchema.optional(),
    }),
  ),

  'automation.created': automations(true, authored),
  'automation.updated': automations(true, authored),
  'automation.deleted': automations(true, automation),
  'automation.paused': automations(
    true,
    automation.extend({ reason: PausedReasonSchema, pausedOn: EventReceiverSchema }),
  ),
  'automation.run_started': automations(true, automationRun),
  'automation.run_finished': automations(
    true,
    automationRun.extend({ status: AutomationRunStatusSchema.extract(['success', 'skipped']) }),
  ),
  'automation.run_failed': automations(true, automationRun.extend({ code: Code })),
  'automation.run_skipped': automations(
    true,
    automationRun.extend({ reason: SkipReasonSchema, ...audience }),
  ),
  'automation.listener_failed': automations(
    true,
    z.strictObject({
      port: z.int().min(1).max(65_535).optional(),
      /** What happened to the listener; not an error code (R4121). */
      code: z.enum(['port_in_use', 'port_moved']),
    }),
  ),
  'automation.host_runs_synced': hostRuns(
    true,
    z.strictObject({
      hostId: HostIdSchema,
      automationIds: z.array(AutomationIdSchema).max(500),
      runCount: Count,
      /** Runs older than 7 days, kept in the history only. */
      oldCount: Count,
    }),
  ),
  'webhook.received': automations(
    true,
    z.strictObject({
      automationId: AutomationIdSchema,
      deliveryId: z.string().min(1).max(256),
      /** Bytes. */
      size: Count,
    }),
  ),
  'bridge.message_dropped': automations(
    true,
    z.strictObject({
      accountId: AccountIdSchema,
      chatId: z.string().min(1).max(128),
      reason: BridgeDropReasonSchema,
      count: z.int().min(1),
      agentId: AgentIdSchema.optional(),
      ...audience,
    }),
  ),
  'integration.event_received': received(
    true,
    account.extend({
      name: EventNameSchema,
      dedupKey: z.string().min(1).max(1_024),
      resource: EventResourceSchema,
      via: z.enum(['poll', 'webhook', 'stream']),
      /** The whole payload. Only the values a filter can use are in `fields`. */
      payloadBlobId: BlobIdSchema,
      fields: z.record(z.string().min(1).max(128), FieldValue),
      causedByRunId: RunIdSchema.optional(),
      causedByAutomationId: AutomationIdSchema.optional(),
      previousObservedAt: IsoTime.optional(),
    }),
  ),
  'integration.events_failing': polling(
    true,
    account.extend({
      resource: EventResourceSchema,
      path: z.enum(['poll', 'webhook']),
      code: Code,
      since: IsoTime,
    }),
  ),
  'integration.events_recovered': polling(
    false,
    account.extend({ resource: EventResourceSchema, path: z.enum(['poll', 'webhook']) }),
  ),
  'event_subscription.changed': subscriptions(
    true,
    account.extend({
      subscriptionId: SubscriptionIdSchema,
      receiver: EventReceiverSchema,
      from: SubscriptionStateSchema,
      to: SubscriptionStateSchema,
      code: Code.optional(),
    }),
  ),

  'worker.started': teams(true, worker),
  'worker.finished': teams(true, worker),
  'worker.failed': teams(true, worker),
  'worker.cancelled': teams(true, worker),
  /** A call a host kept is too old to start by itself (L19 §5.4). */
  'worker.deferred_waiting': teams(
    true,
    z.strictObject({
      hostId: HostIdSchema,
      callId: z.string().min(1).max(128),
      rootRunId: RunIdSchema,
      agentId: AgentIdSchema.optional(),
      recordedAt: IsoTime,
    }),
  ),
  'channel.member_added': teams(true, member),
  'channel.member_removed': teams(true, member),
  'channel.lead_changed': teams(true, member),
} as const;

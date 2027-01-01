import type { WriteTx } from '../../db';
import type { NewInboxItem } from '../item-input';
import type { ConsumedEvent, ConsumedName } from './events';
import { chatHref, pushKey, taskHref } from './keys';
import { commentItem, mentionItem } from './mentions';
import type { InboxConsumerDeps } from './ports';
import { whyFailed } from './why-failed';

type Event<N extends ConsumedName> = Extract<ConsumedEvent, { name: N }>;
type Item = Omit<NewInboxItem, 'eventSeq' | 'at'>;

/** A resource can be longer than a key may be; its start is enough to group by. */
const KEY_MAX = 256;

/** The runs whose end the user waits for. */
const USER_TRIGGERS: ReadonlySet<string> = new Set(['user', 'retry', 'task']);

/** Vendor and product names. They are the same in every language. */
const SOURCES: Record<string, string> = { linear: 'Linear', jira: 'Jira' };
const RUNTIMES: Record<string, string> = {
  'claude-cli': 'Claude Code',
  codex: 'Codex',
  copilot: 'GitHub Copilot',
  acp: 'ACP',
};

/**
 * The items of finished runs, tasks, workers, rules, mentions and refused external events (L25
 * §5.2). An item is made from what the rows say now: something that was settled before the
 * consumer got there asks for nothing.
 */
export function createWorkProducers(deps: Pick<InboxConsumerDeps, 'sources' | 'inbox'>) {
  const { sources, inbox } = deps;
  const agentOf = (id: string) => sources.agentName(id) ?? '';

  function add(event: ConsumedEvent, item: Item | undefined, tx: WriteTx): void {
    if (item) inbox.add({ ...item, eventSeq: event.seq, at: event.at }, tx);
  }

  function assigned({ payload }: Event<'task.assigned'>): Item | undefined {
    const { taskId, agentId, actor, startsRun } = payload;
    if (startsRun || !agentId || (actor.kind !== 'agent' && actor.kind !== 'system')) return;
    const task = sources.task(taskId);
    if (!task) return;
    const common = {
      kind: 'notice',
      coalesceKey: `handoff:${taskId}`,
      href: taskHref(taskId),
      agentId,
      taskId,
    } as const;
    // A task of Koda that a rule assigned came from nowhere, so it reads as a hand-over.
    return actor.kind === 'system' && task.source !== null
      ? {
          ...common,
          titleKey: 'inbox.task_assigned_on_import',
          titleParams: { agent: agentOf(agentId), key: task.key, source: task.source },
        }
      : {
          ...common,
          titleKey: 'inbox.task_handoff',
          titleParams: { agent: agentOf(agentId), key: task.key },
        };
  }

  function held({ payload }: Event<'task.push_pending'>): Item | undefined {
    const { taskId } = payload;
    const task = sources.heldPushes?.forTask(taskId) && sources.task(taskId);
    if (!task) return;
    return {
      kind: 'decision',
      variant: 'task-push',
      titleKey: 'inbox.task_push_pending',
      titleParams: { key: task.key, source: task.source ?? '' },
      coalesceKey: `task-push:${taskId}`,
      needsYouKey: pushKey(taskId),
      href: taskHref(taskId),
      taskId,
    };
  }

  /** What Koda did by itself with a synced task. */
  function synced(taskId: string, titleKey: string): Item | undefined {
    const task = sources.task(taskId);
    if (!task) return;
    return {
      kind: 'notice',
      titleKey,
      titleParams: { key: task.key, source: task.source ?? '' },
      coalesceKey: `task-sync:${taskId}`,
      href: taskHref(taskId),
      taskId,
    };
  }

  /** A worker reports where its caller works, since that is where the user can act on it. */
  function worker(event: Event<'worker.failed' | 'worker.finished'>): Item | undefined {
    const { runId, workerId, depth, detached } = event.payload;
    const run = sources.run(runId);
    const parent = run?.parentRunId ? sources.run(run.parentRunId) : undefined;
    if (!run || !parent) return;
    const common = {
      titleParams: { agent: agentOf(run.agentId) },
      href: chatHref(parent.conversationId),
      agentId: run.agentId,
      conversationId: parent.conversationId,
      runId,
    };
    if (event.name === 'worker.finished') {
      if (detached !== true) return;
      return {
        ...common,
        kind: 'notice',
        titleKey: 'inbox.detached_worker_finished',
        coalesceKey: `detached:${workerId}`,
      };
    }
    if (depth !== 1) return;
    return {
      ...common,
      kind: 'failed',
      variant: 'run-failed',
      titleKey: 'inbox.run_failed',
      ...whyFailed(run),
      coalesceKey: `failed:${parent.conversationId}`,
    };
  }

  /** L10 §5.5.1: an external event that found no acknowledgement of the runtime at its target. */
  function unacknowledged(
    event: Event<'automation.run_skipped' | 'bridge.message_dropped'>,
  ): Item | undefined {
    const { reason, runtime, target = 'local' } = event.payload;
    if (reason !== 'audience' || !runtime) return;
    const agentId =
      event.name === 'bridge.message_dropped'
        ? event.payload.agentId
        : sources.automationAgent(event.payload.automationId);
    if (!agentId) return;
    return {
      kind: 'failed',
      variant: 'external-runtime',
      titleKey: 'inbox.external_runtime_unacknowledged',
      titleParams: { agent: agentOf(agentId), runtime: RUNTIMES[runtime] ?? runtime, target },
      coalesceKey: `external-runtime:${agentId}:${runtime}:${target}`,
      href: `/agents/${agentId}?dialog=audience`,
      agentId,
    };
  }

  function eventSource(
    event: Event<'integration.events_failing' | 'event_subscription.changed'>,
    resource: string,
    titleKey: string,
  ): Item | undefined {
    const { accountId } = event.payload;
    const integration = sources.accountIntegration(accountId);
    if (integration === undefined) return;
    return {
      kind: 'failed',
      titleKey,
      titleParams: { integration, resource },
      coalesceKey: `events:${accountId}:${resource}`.slice(0, KEY_MAX),
      href: `/integrations?${new URLSearchParams({ integration, account: accountId }).toString()}`,
    };
  }

  function itemOf(event: ConsumedEvent): Item | undefined {
    switch (event.name) {
      case 'task.commented': {
        const { taskId, eventId, actor } = event.payload;
        const said = actor.kind === 'agent' ? sources.mentions.inComment(eventId) : undefined;
        return said && commentItem(sources, taskId, said);
      }
      case 'rule.pending_confirmation': {
        const rule = sources.pendingRule(event.payload.ruleId);
        if (!rule) return;
        return {
          kind: 'decision',
          titleKey: 'inbox.rule_pending',
          titleParams: { agent: rule.agentId ? agentOf(rule.agentId) : '' },
          coalesceKey: `rule:${event.payload.ruleId}`,
          href: '/settings/safety',
          ...(rule.agentId ? { agentId: rule.agentId } : {}),
        };
      }
      case 'task.assigned':
        return assigned(event);
      case 'task.push_pending':
        return held(event);
      case 'task.push_resolved':
        return event.payload.expired
          ? synced(event.payload.taskId, 'inbox.task_push_dropped')
          : undefined;
      case 'task.sync_conflict':
        return synced(event.payload.taskId, 'inbox.task_sync_conflict');
      case 'task.routing_failed': {
        const { taskId } = event.payload;
        const task = sources.task(taskId);
        return (
          task && {
            kind: 'failed',
            titleKey: 'inbox.routing_failed',
            titleParams: { key: task.key },
            coalesceKey: `routing:${taskId}`,
            href: taskHref(taskId),
            taskId,
          }
        );
      }
      case 'task_source.changed': {
        const { linkId, source, to, reason } = event.payload;
        const stopped = to !== 'active' && reason !== 'user';
        const scope = stopped ? sources.taskSourceScope(linkId) : undefined;
        if (scope === undefined) return;
        return {
          kind: 'failed',
          titleKey: 'inbox.task_source_stopped',
          titleParams: { source: SOURCES[source] ?? source, scope },
          coalesceKey: `task-source:${linkId}`,
          href: '/settings/tasks',
        };
      }
      case 'worker.failed':
      case 'worker.finished':
        return worker(event);
      case 'automation.run_skipped':
      case 'bridge.message_dropped':
        return unacknowledged(event);
      case 'integration.events_failing':
        return eventSource(event, event.payload.resource, 'inbox.events_failing');
      case 'event_subscription.changed': {
        const { to, subscriptionId } = event.payload;
        const resource =
          to === 'failing' ? sources.subscriptionResource(subscriptionId) : undefined;
        return resource === undefined
          ? undefined
          : eventSource(event, resource, 'inbox.subscription_failing');
      }
      default:
        return undefined;
    }
  }

  return {
    apply(event: ConsumedEvent, tx: WriteTx): void {
      if (event.name === 'rule.updated' || event.name === 'rule.deleted') {
        const { ruleId } = event.payload;
        if (!sources.pendingRule(ruleId))
          inbox.resolve({ coalesceKey: `rule:${ruleId}` }, 'closed', tx);
        return;
      }
      add(event, itemOf(event), tx);
    },

    /** Work that ended while the user looked elsewhere. An automation has its own destination. */
    finished(event: Event<'run.completed'>, tx: WriteTx): void {
      const { runId, trigger, parentRunId } = event.payload;
      const run = sources.run(runId);
      if (!run || run.automationRunId !== null) return;
      // An agent that calls the person says more than that it finished.
      const said = sources.mentions.inRun(runId);
      if (said) return add(event, mentionItem(sources, said, runId), tx);
      if (!USER_TRIGGERS.has(trigger) || parentRunId) return;
      const chat = chatHref(run.conversationId);
      const href = run.taskId ? taskHref(run.taskId) : chat;
      if (sources.viewing?.(chat) || sources.viewing?.(href)) return;
      const words = sources.lastWords(runId);
      add(
        event,
        {
          kind: 'finished',
          titleKey: 'inbox.run_finished',
          titleParams: { agent: agentOf(run.agentId) },
          coalesceKey: `finished:${run.conversationId}`,
          href,
          ...(words ? { bodyText: words } : {}),
          agentId: run.agentId,
          conversationId: run.conversationId,
          ...(run.taskId ? { taskId: run.taskId } : {}),
          runId,
        },
        tx,
      );
    },
  };
}

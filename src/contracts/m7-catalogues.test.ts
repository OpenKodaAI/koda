import { describe, expect, it } from 'vitest';
import { M7_IDS as ids } from './entities/m7-entities.fixtures';
import { ERROR_CATALOGUE } from './errors';
import { M7_ERROR_CATALOGUE } from './errors-m7';
import { EVENT_CATALOGUE } from './events';
import { M7_EVENT_CATALOGUE } from './events-m7';

type Name = keyof typeof M7_EVENT_CATALOGUE;
const names = Object.keys(M7_EVENT_CATALOGUE) as Name[];
const accepts = (name: Name, payload: unknown) =>
  M7_EVENT_CATALOGUE[name].payload.safeParse(payload).success;

const user = { kind: 'user' };
const task = { taskId: ids.task };
const linked = { ...task, linkId: ids.source };
const auto = { automationId: ids.automation, ownerKind: 'workspace' };
const run = { ...auto, automationRunId: ids.automationRun };
const account = { source: 'github', accountId: ids.account };
const onAccount = { ...account, resource: 'acme/app' };
const worker = { workerId: ids.run, runId: ids.run, rootRunId: ids.run, depth: 1 };
const member = { conversationId: ids.conversation, agentId: ids.agent };
const AT = '2026-12-29T09:00:00.000Z';

const samples: Record<Name, object> = {
  'task.created': { ...task, actor: user },
  'task.updated': { ...task, actor: { kind: 'agent', agentId: ids.agent } },
  'task.status_changed': {
    ...task,
    actor: { kind: 'system' },
    fromStateId: 'backlog',
    toStateId: ids.state,
    via: 'external',
  },
  'task.assigned': { ...task, actor: user, agentId: ids.agent, startsRun: true },
  'task.commented': { ...task, actor: user, eventId: ids.event, mentions: [ids.agent] },
  'task.run_linked': { ...task, runId: ids.run },
  'task.routing_failed': { ...task, reason: 'no_lead' },
  'task.external_linked': { ...task, source: 'jira', externalRef: 'ENG-4' },
  'task.sync_conflict': { ...linked, field: 'title', kept: 'upstream' },
  'task.push_pending': { ...linked, outboxId: ids.outbox, field: 'comment', reason: 'send_failed' },
  'task.push_resolved': { ...linked, outboxId: ids.outbox, outcome: 'pushed', expired: false },
  'task_source.changed': {
    linkId: ids.source,
    source: 'linear',
    accountId: ids.account,
    from: 'active',
    to: 'paused',
    reason: 'account',
  },
  'automation.created': { ...auto, author: 'agent', authorRunId: ids.run },
  'automation.updated': { ...auto, author: 'user' },
  'automation.deleted': auto,
  'automation.paused': { ...auto, reason: 'failures', pausedOn: `host:${ids.host}` },
  'automation.run_started': run,
  'automation.run_finished': { ...run, status: 'success' },
  'automation.run_failed': { ...run, code: 'automation.timeout' },
  'automation.run_skipped': { ...run, reason: 'kill-switch' },
  'automation.listener_failed': { port: 7331, code: 'port_moved' },
  'automation.host_runs_synced': {
    hostId: ids.host,
    automationIds: [ids.automation],
    runCount: 2,
    oldCount: 0,
  },
  'webhook.received': { automationId: ids.automation, deliveryId: 'd-1', size: 120 },
  'bridge.message_dropped': {
    accountId: ids.account,
    chatId: '42',
    reason: 'unpaired',
    count: 1,
  },
  'integration.event_received': {
    ...onAccount,
    name: 'issue.opened',
    dedupKey: 'issue:4:opened',
    via: 'poll',
    payloadBlobId: `blb_${'a'.repeat(64)}`,
    fields: { state: 'open', number: 4, draft: false, assignee: null },
  },
  'integration.events_failing': {
    ...onAccount,
    path: 'webhook',
    code: 'automation.subscription_unverified',
    since: AT,
  },
  'integration.events_recovered': { ...onAccount, path: 'poll' },
  'event_subscription.changed': {
    ...account,
    subscriptionId: ids.subscription,
    receiver: 'desktop',
    from: 'pending',
    to: 'verified',
  },
  'worker.started': worker,
  'worker.finished': worker,
  'worker.failed': { ...worker, agentId: ids.agent },
  'worker.cancelled': { ...worker, detached: true },
  'worker.deferred_waiting': {
    hostId: ids.host,
    callId: 'call-1',
    rootRunId: ids.run,
    recordedAt: AT,
  },
  'channel.member_added': member,
  'channel.member_removed': member,
  'channel.lead_changed': member,
};

describe('the M7 events (L17 §3.5, L18 §2.6, L19 §3.4)', () => {
  it('adds 36 names, one of them for the bus only', () => {
    expect(names).toHaveLength(36);
    expect(Object.keys(EVENT_CATALOGUE)).toHaveLength(287);
    expect(names.filter((name) => !M7_EVENT_CATALOGUE[name].stored)).toEqual([
      'integration.events_recovered',
    ]);
    expect(names.filter((name) => M7_EVENT_CATALOGUE[name].audit)).toEqual([]);
  });

  it.each(names)('%s takes its payload and nothing more', (name) => {
    expect(M7_EVENT_CATALOGUE[name].payload.safeParse(samples[name]).error).toBeUndefined();
    for (const extra of [{ text: 'words' }, { body: '{}' }, { secret: 'x' }])
      expect(accepts(name, { ...samples[name], ...extra })).toBe(false);
  });

  it('keeps an upstream person’s name and long vendor text out', () => {
    expect(accepts('task.created', { ...task, actor: { kind: 'external', name: 'Ana' } })).toBe(
      false,
    );
    const received = samples['integration.event_received'];
    const fields = { title: 'x'.repeat(201) };
    expect(accepts('integration.event_received', { ...received, fields })).toBe(false);
  });

  it('gives each run outcome its own event', () => {
    expect(accepts('automation.run_finished', { ...run, status: 'skipped' })).toBe(true);
    for (const status of ['failed', 'cancelled', 'running'])
      expect(accepts('automation.run_finished', { ...run, status }), status).toBe(false);
  });
});

describe('the M7 errors (L17 §3, L18 §3, L19 §3)', () => {
  it('adds 76 codes and repeats none', () => {
    expect(Object.keys(M7_ERROR_CATALOGUE)).toHaveLength(76);
    expect(Object.keys(ERROR_CATALOGUE)).toHaveLength(622);
  });

  it('calls only a limit that passes with time retryable', () => {
    const retryable = Object.entries(M7_ERROR_CATALOGUE).filter(([, entry]) => entry.retryable);
    expect(retryable.map(([code]) => code)).toEqual(['automation.rate_limited']);
  });
});

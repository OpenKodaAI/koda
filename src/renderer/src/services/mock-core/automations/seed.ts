import type { AutomationRun as FixtureRun, RoutineTrigger as FixtureTrigger } from '@/domain';
import type { RoutineTrigger } from '@koda/contracts/entities/automation-trigger';
import { agents } from '../../../mocks/agents';
import { automations as fixtures } from '../../../mocks/automations';
import { fixtureId } from '../kernel';
import type { MockAutomations, StoredAutomation, StoredRun } from './state';

/** The demo automations and routines, as stored rows. */

const DAY = 24 * 3_600_000;

const DESTINATIONS: Record<string, string> = {
  Nova: 'dm-nova',
  Bolt: 'dm-bolt',
  Rune: 'dm-rune',
  '#launch': 'launch',
};

/** Vendor names of the events that older fixtures call something else. */
const EVENTS: Record<string, string> = {
  'issue.opened': 'issues.opened',
  'check_suite.failed': 'workflow_run.failed',
  'release.created': 'release.published',
};

function triggerOf(trigger: FixtureTrigger): RoutineTrigger {
  const { label } = trigger;
  if (trigger.kind === 'schedule')
    return {
      kind: 'schedule',
      label,
      cron: trigger.cron ?? '0 9 * * *',
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      missed: 'run-once',
      catchUpMax: 3,
      overlap: 'skip',
    };
  const external = { label, filter: '', payloadIsRequest: false, overlap: 'queue' as const };
  if (trigger.kind === 'webhook') return { kind: 'webhook', scheme: 'koda', ...external };
  const event = trigger.event ?? '';
  return {
    kind: 'event',
    integrationId: trigger.integrationId ?? 'github',
    event: EVENTS[event] ?? event,
    delivery: 'auto',
    ...external,
  };
}

function runOf(automationId: StoredAutomation['id'], kind: string, run: FixtureRun): StoredRun {
  const skipped = run.status === 'skipped';
  const failed = run.status === 'failed';
  const seconds = run.durationSeconds ?? 0;
  return {
    id: fixtureId('arn', run.id),
    automationId,
    cause: kind === 'schedule' ? 'schedule' : kind === 'webhook' ? 'webhook' : 'event',
    status: run.status,
    ...(skipped ? { skipReason: 'unchanged' as const } : {}),
    startedAt: run.startedAt,
    endedAt: new Date(Date.parse(run.startedAt) + seconds * 1000).toISOString(),
    durationSeconds: skipped ? null : seconds,
    summary: skipped ? '' : run.summary,
    ...(failed ? { error: { code: 'model.unavailable' as const } } : {}),
    tokens: skipped ? null : (run.tokens ?? null),
    billedUsd: skipped ? null : (run.costUsd ?? null),
    equivalentUsd: null,
    origin: 'local',
  };
}

const shared = {
  maxRunSeconds: 600,
  maxRunsPerHour: 20,
  skipIfUnchanged: false,
  author: 'user',
} as const;

const hookOf = (trigger: RoutineTrigger, slug: string) =>
  trigger.kind === 'webhook'
    ? { token: fixtureId('sec', slug).slice(4).toLowerCase(), secret: `whsec_demo_${slug}` }
    : { token: null, secret: null };

export function seedAutomations({ rows }: MockAutomations): void {
  for (const row of fixtures) {
    const id = fixtureId('aut', row.id);
    const conversation = DESTINATIONS[row.destination.label];
    const trigger = triggerOf(row.trigger);
    rows.set(id, {
      ...shared,
      id,
      owner: 'workspace',
      name: row.name,
      description: row.description,
      agentId: row.agentId === null ? null : fixtureId('agt', row.agentId),
      prompt: row.prompt,
      trigger,
      destination: {
        kind: row.destination.kind,
        label: row.destination.label,
        ...(row.destination.kind === 'conversation' && conversation
          ? { conversationId: fixtureId('cnv', conversation) }
          : {}),
      },
      enabled: row.enabled,
      // The two newest runs of the paused one failed.
      ...(row.enabled ? {} : { pausedReason: 'failures' as const }),
      createdAt: row.createdAt,
      updatedAt: row.createdAt,
      ...hookOf(trigger, row.id),
      runs: row.runs.map((run) => runOf(id, trigger.kind, run)),
    });
  }
  for (const agent of agents) seedRoutines(rows, agent);
}

function seedRoutines(rows: MockAutomations['rows'], agent: (typeof agents)[number]): void {
  agent.routines.forEach((routine, index) => {
    const id = fixtureId('rtn', routine.id);
    const trigger = triggerOf(routine.trigger);
    // One that an agent wrote waits for a person: strangers could start it (L18 §5.15).
    const asks = trigger.kind === 'webhook' && !routine.enabled;
    const createdAt = new Date(Date.parse(agent.createdAt) + index * DAY).toISOString();
    rows.set(id, {
      ...shared,
      ...(asks ? { author: 'agent' as const } : {}),
      id,
      owner: 'agent',
      name: routine.name,
      description: '',
      agentId: fixtureId('agt', agent.id),
      prompt: routine.instruction,
      trigger,
      destination: { kind: 'conversation', label: '' },
      enabled: routine.enabled,
      ...(routine.enabled
        ? {}
        : { pausedReason: asks ? ('needs-confirmation' as const) : ('user' as const) }),
      createdAt,
      updatedAt: createdAt,
      ...(asks ? { token: null, secret: null } : hookOf(trigger, routine.id)),
      runs: routine.lastRunAt
        ? [
            {
              id: fixtureId('arn', `${routine.id}-last`),
              automationId: id,
              cause: trigger.kind,
              status: 'success',
              startedAt: routine.lastRunAt,
              endedAt: routine.lastRunAt,
              durationSeconds: null,
              summary: '',
              tokens: null,
              billedUsd: null,
              equivalentUsd: null,
              origin: 'local',
            },
          ]
        : [],
    });
  });
}

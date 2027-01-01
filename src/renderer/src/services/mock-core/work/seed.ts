import type { Task, TaskEvent } from '@koda/contracts/entities/tasks';
import type { TaskPush } from '@koda/contracts/entities/task-sync';
import { tasks } from '../../../mocks/tasks';
import { taskPushes, taskSuggestions, taskUpstream } from './sync-fixtures';
import { taskWorkflow } from '../../../mocks/workflow';
import { fixtureId, mockUlid } from '../kernel';
import { isClosed } from './filter';
import { issueRef } from './issues';
import { KINDS, TRIGGERS } from './kinds';
import type { MockWork, StoredEvent, TaskRow } from './rows';

/** The demo board under contract ids. Every task keeps the id its fixture name gives it. */

type FixtureTask = (typeof tasks)[number];

/** A built-in state is named after its kind; only the added ones have an id of their own. */
const stateId = (slug: string): Task['stateId'] =>
  KINDS.find((kind) => kind === slug) ?? fixtureId('wfs', slug);
const ID = /\/(chat|code)\/([a-z0-9-]+)/;

/** `/chat/dm-rune` → `/chat/cnv_…`, `/code/acme-web/…` → `/code/rep_…/…`. */
export const coreHref = (href: string) =>
  href.replace(ID, (_, area: string, slug: string) =>
    area === 'chat' ? `/chat/${fixtureId('cnv', slug)}` : `/code/${fixtureId('rep', slug)}`,
  );

const actor = (value: FixtureTask['events'][number]['actor']): TaskEvent['actor'] =>
  value.kind === 'agent' ? { kind: 'agent', agentId: fixtureId('agt', value.agentId) } : value;

function code(text: string): string {
  if (!text.startsWith('::')) return '::comment';
  const [, name, value] = /^::([a-z-]+):?(.*)$/.exec(text) ?? [];
  if (name === 'status') return `::status:${stateId(value ?? '')}`;
  if (name === 'assigned' && value) return `::assigned:${fixtureId('agt', value)}`;
  return text;
}

function history(task: FixtureTask): StoredEvent[] {
  // A move of the fixtures left the first state of the kind before it.
  let from = stateId('planned');
  const events = task.events.map((event): StoredEvent => {
    const value = code(event.text);
    const moved = value.startsWith('::status:');
    const before = from;
    if (moved) from = value.slice('::status:'.length) as typeof from;
    return {
      id: fixtureId('tev', event.id),
      at: event.at,
      actor: actor(event.actor),
      code: value,
      text: value === '::comment' ? event.text : '',
      ...(event.via ? { via: event.via } : {}),
      ...(moved ? { from: before } : {}),
    };
  });
  return events.reverse();
}

function development(value: NonNullable<FixtureTask['development']>): Task['development'] {
  const { pull, run, branch } = value;
  const { reviewerAgentId, ...facts } = pull ?? {};
  return {
    ...(branch ? { branch } : {}),
    ...(pull
      ? {
          pull: {
            ...(facts as typeof pull),
            href: coreHref(pull.href),
            ...(reviewerAgentId ? { reviewerAgentId: fixtureId('agt', reviewerAgentId) } : {}),
          } as never,
        }
      : {}),
    ...(run
      ? {
          run: {
            agentId: fixtureId('agt', run.agentId),
            state: run.state,
            // The words of a run are known once it finished (R4225).
            summary: run.state === 'finished' ? run.summary : '',
            at: run.at,
            ...(run.href ? { href: coreHref(run.href) } : {}),
          },
        }
      : {}),
  };
}

function seedRow(task: FixtureTask, index: number): TaskRow {
  const { stateId: state, assigneeAgentId, development: dev, dueAt, waitingReason } = task;
  const upstream = taskUpstream[task.id];
  const { issue, repo, ...external } = upstream ?? {};
  const repoId = repo ? fixtureId('rep', repo) : undefined;
  const pushes = (taskPushes[task.id] ?? []).map(({ id, ...push }): TaskPush => ({
    ...push,
    id: fixtureId('tso', id),
  }));
  return {
    task: {
      id: fixtureId('tsk', task.id),
      key: task.key as Task['key'],
      title: task.title,
      description: task.description,
      status: task.status,
      stateId: stateId(state ?? task.status),
      priority: task.priority,
      labels: [...task.labels],
      subtasks: task.subtasks.map((item) => ({ ...item, id: fixtureId('sub', item.id) })),
      links: task.links.map((link, at) => ({
        id: mockUlid(9_000_000 + index * 100 + at),
        kind: link.kind,
        label: link.label,
        href: coreHref(link.href),
      })),
      events: [],
      source: task.source ?? 'koda',
      version: 1,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      ...(assigneeAgentId ? { assigneeAgentId: fixtureId('agt', assigneeAgentId) } : {}),
      ...(dueAt ? { dueAt } : {}),
      ...(waitingReason ? { waitingReason } : {}),
      ...(repoId ? { repoId } : {}),
      ...(upstream ? { external: external as Task['external'] & object } : {}),
      ...(dev ? { development: development(dev) as Task['development'] & object } : {}),
    },
    history: history(task),
    suggestions: (taskSuggestions[task.id] ?? []).map((item, at) => ({
      ...item,
      id: mockUlid(9_500_000 + index * 100 + at),
      repoId: fixtureId('rep', item.repoId),
    })),
    pushes,
    preWait: task.status === 'needs-you' ? stateId('in-progress') : null,
    routing: false,
    closedAt: isClosed(task.status) ? Date.parse(task.updatedAt) : null,
    chats: new Map(),
    runId: null,
    ...(issue && repoId ? { issue: issueRef(repoId, issue) } : {}),
  };
}

export function seedWork(work: MockWork, demo: boolean): void {
  const { states, labels, rules } = structuredClone(taskWorkflow);
  work.workflow = {
    states: states
      .filter((state) => demo || KINDS.some((kind) => kind === state.id))
      .map((state) => ({ ...state, id: stateId(state.id) })),
    labels: demo
      ? labels
          .map((label) => ({ ...label, id: fixtureId('lbl', label.id) }))
          .sort((a, b) => (a.name < b.name ? -1 : 1))
      : [],
    rules: TRIGGERS.map((trigger) => {
      const slug = rules.find((rule) => rule.trigger === trigger)?.stateId;
      const known = slug === 'staging' && !demo ? 'done' : slug;
      return { trigger, stateId: known ? stateId(known) : null };
    }),
  };
  if (demo) work.rows = structuredClone(tasks).map(seedRow);
}

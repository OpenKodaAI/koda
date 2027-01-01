import * as z from 'zod';
import type { Task } from '@koda/contracts/entities/tasks';
import type { WorkServices } from '@koda/contracts/rpc/connection-service';
import { settingDef } from '@koda/contracts/settings';
import { createEventCursors, createWorkEvents, type WorkEvents } from '../../db';
import type { ConversationsModule, EngineRuns } from '../../engine';
import type { GuardrailsPolicy } from '../../guardrails';
import type { ToolsModule } from '../../tools';
import {
  createTaskBoard,
  type BoardAgent,
  type RunFacts,
  type TaskBoard,
  type TaskFacets,
  type TaskRunHooks,
  type Writer,
} from '../../work/board';
import { createDevelopment, type DevelopmentModule } from '../../work/development';
import { createTaskRuns, type TaskRunsModule } from '../../work/task-runs';
import { forgeFacts, taskProjects, type TaskCode } from './m7-task-code';
import { taskAgents, taskEngine } from './m7-task-engine';
import { late } from './late';
import type { Kernel } from './types';

/** The defaults of L09 §5.6.3 stand in for a row that is missing or was reset. */
const DEPTH = { key: 'guardrails.tasks.maxChainDepth', value: 2 };
const STARTS = { key: 'guardrails.tasks.maxSystemStartsPerRootRun', value: 5 };

const ENDED = new Set(['completed', 'failed', 'cancelled']);

interface AgentRow {
  id: string;
  name: string;
  state: string;
}

interface RunRow {
  root_run_id: string;
  session_id: string;
  agent_id: string;
  chain_depth: number;
  purpose: string;
  status: string;
  task_id: string | null;
}

export interface Tasks {
  board: TaskBoard;
  runs: TaskRunsModule;
  development: DevelopmentModule;
  /** `tasks.*` and `workflow.*` of every module behind them. */
  services: Pick<WorkServices, 'tasks' | 'workflow'>;
  /** Gives the task to an agent for this person and makes sure that it works on it. */
  assign(taskId: string, agentId: string, by: Writer): void;
  /** The run behind a tool call, for every tool that starts work (L09 §5.6.3). */
  facts(runId: string): RunFacts | undefined;
  maxChainDepth(): number;
  /** Tasks that this run created with a tool. */
  created(runId: string): number;
  /** The durable consumers of tasks and what follows them (L18 §2.5). */
  events: WorkEvents;
  /** Catches up with the stored events; every consumer has to be registered by then. */
  start(): void;
}

/**
 * The board of L17 over the kernel's database. The SQL below is the one place that reads agents,
 * repositories, runs and tool calls for it.
 */
export function buildTasks(
  k: Kernel,
  deps: {
    policy: GuardrailsPolicy;
    tools: ToolsModule;
    conversations: ConversationsModule['service'];
    runs: EngineRuns;
    killSwitch: { isEngaged(): boolean };
    untrusted(text: string, source: string): string;
    vault: { onUnlocked(handler: () => void): () => void };
    /** The tracker of a task (L17 §5.10). */
    external(): TaskFacets | undefined;
    code(): TaskCode & ReturnType<Parameters<typeof taskProjects>[1]>;
  },
): Tasks {
  const { conn } = k.db;
  const agents = "select id, name, state from agents where state <> 'deleting'";
  const agent = conn.prepare(`${agents} and id = ?`);
  const everyone = conn.prepare(`${agents} order by sort_key, id`);
  const repo = conn.prepare('select 1 from repos where id = ?');
  const run = conn.prepare(
    `select root_run_id, session_id, agent_id, chain_depth, purpose, status, task_id
       from runs where id = ?`,
  );
  // A call whose outcome is unknown may have created its task, so it counts.
  const created = conn
    .prepare(
      `select count(*) from tool_calls where run_id = ? and tool_name = 'task_create'
          and status in ('done', 'unknown')`,
    )
    .pluck();
  const tasksCreated = (runId: string) => created.get(runId) as number;
  const toAgent = ({ id, name, state }: AgentRow): BoardAgent => ({
    id,
    name,
    archived: state === 'archived',
  });
  const agentOf = (id: string) => {
    const row = agent.get(id) as AgentRow | undefined;
    return row ? toAgent(row) : undefined;
  };

  const taint = conn
    .prepare<[string], string>('select sources from session_taint where session_id = ?')
    .pluck();
  const readFrom = (sessionId: string) =>
    z.array(z.string()).parse(JSON.parse(taint.get(sessionId) ?? '[]'));

  function facts(runId: string): RunFacts | undefined {
    const row = run.get(runId) as RunRow | undefined;
    if (!row) return undefined;
    return {
      runId,
      rootRunId: row.root_run_id,
      agentId: row.agent_id,
      chainDepth: row.chain_depth,
      mode: deps.policy.guardrails.effectiveMode(runId),
      tainted: deps.policy.taint.state(row.session_id) === 'tainted',
      worksOnTaskId: row.task_id,
      taintSources: readFrom(row.session_id),
      // A stopped search answers nothing any more: the person chose otherwise meanwhile.
      routesTaskId: row.purpose === 'routing' && !ENDED.has(row.status) ? row.task_id : null,
    };
  }

  function leadId(): string | null {
    const id = k.settings.get('workspace.leadAgentId');
    const lead = typeof id === 'string' ? agentOf(id) : undefined;
    return lead && !lead.archived ? lead.id : null;
  }
  const limit = ({ key, value }: typeof DEPTH) => {
    const stored = settingDef(key)?.schema.safeParse(k.settings.get(key));
    return stored?.success && typeof stored.data === 'number' ? stored.data : value;
  };

  // The board asks these at call time, when both modules exist.
  const parts = {
    runs: late<TaskRunsModule>('task runs'),
    development: late<DevelopmentModule>('task development'),
  };
  const engine = taskEngine(k, {
    conversations: deps.conversations,
    runs: deps.runs,
    taint: deps.policy.taint,
  });
  const board = createTaskBoard({
    db: k.db,
    feed: k.feed,
    clock: k.clock,
    ids: k.ids,
    events: k.events,
    domainBus: k.domainBus,
    agents: { get: agentOf, all: () => (everyone.all() as AgentRow[]).map(toAgent), leadId },
    runs: { facts, tasksCreated },
    repoExists: (id) => repo.get(id) !== undefined,
    maxChainDepth: () => limit(DEPTH),
    links: {
      ofRun: (runId) => parts.runs.get().tasksOfRun(runId),
      ofBranch: (...input) => parts.development.get().links.ofBranch(...input),
      ofPull: (...input) => parts.development.get().links.ofPull(...input),
      otherPullOpen: (...input) => parts.development.get().links.otherPullOpen(...input),
    },
    facets: {
      of(ids, detail) {
        const external = deps.external()?.of(ids, detail);
        const runs = parts.runs.get().facets(ids);
        const code = parts.development.get().facets(ids);
        return new Map(
          ids.flatMap((id): [string, Pick<Task, 'development' | 'external' | 'pushes'>][] => {
            const run = runs.get(id);
            const found = { ...code.get(id), ...(run ? { run } : {}) };
            const all = {
              ...external?.get(id),
              ...(Object.keys(found).length === 0 ? {} : { development: found }),
            };
            return Object.keys(all).length === 0 ? [] : [[id, all]];
          }),
        );
      },
    },
  });
  deps.tools.registerWork(board.tools);

  const agentsOf = taskAgents(k, leadId);
  const runs = createTaskRuns({
    ...k,
    board,
    engine,
    agents: agentsOf,
    killSwitch: deps.killSwitch,
    untrusted: deps.untrusted,
    limits: { chainDepth: () => limit(DEPTH), startsPerRoot: () => limit(STARTS) },
    warn: (message, fields) => k.logger.warn(message, fields),
  });
  parts.runs.set(runs);
  const development = createDevelopment({
    ...k,
    board,
    forge: forgeFacts(k, deps.code),
    projects: taskProjects(k, deps.code),
    agents: { name: (id) => agentOf(id)?.name, works: agentsOf.works },
    branchPrefix: () => String(k.settings.get('git.branchPrefix') ?? ''),
    warn: (message, fields) => k.logger.warn(message, fields),
  });
  parts.development.set(development);
  const hooks: TaskRunHooks = { ...runs.hooks, linkAccepted: development.linkAccepted };
  board.attachRuns(hooks);

  const events = createWorkEvents({
    db: k.db,
    clock: k.clock,
    cursors: createEventCursors(k),
    onFeedAppended: (handler) => k.bus.on('feed.appended', () => handler()),
    warn: (message, fields) => k.logger.warn(message, fields),
  });
  // A branch or pull request is linked before the rules look for the task of its event.
  const unfollow = development.follow(events);
  board.follow(events);
  runs.follow(events);
  const off = [
    unfollow,
    deps.vault.onUnlocked(runs.modelsChanged),
    k.domainBus.on('provider.connected', runs.modelsChanged),
  ];
  k.bus.on('core.stopping', () => {
    for (const stop of off) stop();
    events.stop();
  });
  const { tasks, workflow } = board.services;
  return {
    created: tasksCreated,
    board,
    runs,
    development,
    services: {
      ...(workflow ? { workflow } : {}),
      tasks: { ...tasks, ...runs.services, ...development.services },
    },
    assign(taskId, agentId, by) {
      k.db.write((tx) => {
        const before = board.reads.find(taskId);
        board.writes.edit(tx, taskId, { assignee: agentId }, by);
        if (before?.assignee_agent_id === agentId) runs.ensure(tx, taskId, by.principal);
      });
    },
    facts,
    maxChainDepth: () => limit(DEPTH),
    events,
    start: () => events.start(),
  };
}

import type { Activity } from '@koda/contracts/host-bridge';
import {
  createActivityConsumer,
  createAgentLive,
  runActivityOf,
  type AgentLive,
  type Agents,
} from '../../agents';
import { createEventCursors } from '../../db';
import type { CancelTimer } from '../../kernel';
import type { ContextModule } from '../../context';
import type { EngineRuns } from '../../engine';
import type { InboxService } from '../../inbox';
import { createStatus, type Status, type SnapshotSources, type VisibleProject } from '../../status';
import { keyOf } from '../../work/board';
import { createToday, type TodaySource } from '../../usage';
import type { LiveFacade } from '../routes/live';
import type { Late } from './late';
import type { StatusParts } from './m8-status';
import type { Kernel } from './types';

/**
 * Step 10 of the M3 breakdown §2.5 (package L): live facts of agents, the status stream and
 * `usage.today`, over S's run facts, X's context usage, A's kill switch, P's sandbox status, the
 * inbox and the usage ledger. Every number is read from real state; a missing source is unknown.
 */

export interface LiveArea {
  facade: LiveFacade;
  /** Boot catch-up of the durable `activity` consumer (L10 AC 27); not in safe mode. */
  start(): void;
  agentLive: AgentLive;
  status: Status;
  today: TodaySource;
  stop(): void;
}

const TRAY_COALESCE_MS = 250;
const ACTIVE = "('queued', 'running', 'waiting_approval', 'waiting_input', 'paused', 'held')";

export function buildLive(
  k: Kernel,
  deps: {
    agents: Agents;
    engineRuns: Late<EngineRuns>;
    context: ContextModule;
    inbox: InboxService;
    killSwitch: { isEngaged(): boolean };
    sandboxStatus: () => string;
    terminals?: SnapshotSources['terminals'];
    visibleProject?: VisibleProject;
    /** The machine, sync, focus and limits (`m8-status.ts`). */
    parts?: Pick<StatusParts, 'sources' | 'onChanged'>;
    /** L01 §5.5 counts from the run table (`core/status`). */
    activity: () => Activity;
    /** L21 §5.9.9: both the budget timer and status readers observe the same boundary. */
    onDayChanged: () => void;
  },
): LiveArea {
  const { conn } = k.db;
  const titleRow = conn.prepare('select title from conversations where id = ?').pluck();
  const titles = { title: (id: string) => (titleRow.get(id) as string | undefined) ?? '' };
  const facts = {
    forAgent: (agentId: string) => deps.engineRuns.get().liveFacts.forAgent(agentId),
    forAgents: (agentIds: readonly string[]) => deps.engineRuns.get().liveFacts.forAgents(agentIds),
  };
  const noticeRow = conn.prepare(
    'select read_at from inbox_items where run_id = ? order by at desc limit 1',
  );
  // The session of its latest run, else the latest one that it leads.
  const sessionsOf = conn.prepare(
    `select a.value agentId, coalesce(
      (select session_id from runs where agent_id = a.value
        order by (status in ${ACTIVE}) desc, coalesce(started_at, queued_at) desc limit 1),
      (select s.id from sessions s join conversations c on c.id = s.conversation_id
        where c.lead_agent_id = a.value order by s.created_at desc limit 1)) sessionId
      from json_each(?) a`,
  );
  const usageOf = (agentIds: readonly string[]) => {
    const rows = sessionsOf.all(JSON.stringify(agentIds)) as {
      agentId: string;
      sessionId: string | null;
    }[];
    return new Map(
      rows.map(({ agentId, sessionId }) => [
        agentId,
        sessionId ? deps.context.accounting.contextUsage(sessionId) : null,
      ]),
    );
  };
  const agentLive = createAgentLive({
    clock: k.clock,
    feed: k.feed,
    bus: k.bus,
    domainBus: k.domainBus,
    logger: k.logger,
    facts,
    titles,
    agents: {
      list: () =>
        deps.agents.directory
          .list()
          .map((agent) => ({ id: agent.id, paused: agent.state === 'paused' })),
    },
    // No inbox item for the run (package A produces them) counts as unread.
    notices: {
      unread(runId) {
        const row = noticeRow.get(runId) as { read_at: number | null } | undefined;
        return row === undefined || row.read_at === null;
      },
    },
    context: {
      forAgent: (agentId) => usageOf([agentId]).get(agentId) ?? null,
      forAgents: usageOf,
    },
  });
  const runningRows = conn.prepare(
    `select id, agent_id, session_id, conversation_id, started_at from runs
      where status = 'running' and started_at is not null order by started_at, id limit 200`,
  );
  const needsYou = conn.prepare('select count(*) from needs_you').pluck();
  const today = createToday({
    db: k.db,
    clock: k.clock,
    timezone: () => {
      const value = k.settings.get('timezone');
      return typeof value === 'string' ? value : 'auto';
    },
  });
  const status = createStatus({
    ...deps.parts?.sources,
    visibleProject: deps.visibleProject,
    clock: k.clock,
    feed: k.feed,
    bus: k.bus,
    domainBus: k.domainBus,
    logger: k.logger,
    version: k.opened.appVersion,
    today,
    killSwitch: deps.killSwitch,
    terminals: deps.terminals,
    onDayChanged: deps.onDayChanged,
    sandbox: { local: () => ({ target: 'local', status: deps.sandboxStatus() }) },
    // A's `needsYou.count` replaces this read of the projection when the producers land.
    needsYou: { count: () => needsYou.get() as number },
    inbox: { unread: () => deps.inbox.counts().all },
    runs: {
      running() {
        const rows = runningRows.all() as {
          id: string;
          agent_id: string;
          session_id: string;
          conversation_id: string;
          started_at: number;
        }[];
        return rows.map((row) => {
          const fact = facts.forAgent(row.agent_id).find((f) => f.runId === row.id);
          return {
            agentId: row.agent_id,
            runId: row.id,
            sessionId: row.session_id,
            conversationId: row.conversation_id,
            startedAt: row.started_at,
            activity: fact
              ? runActivityOf(fact, titles.title)
              : {
                  key: 'agent.activity.thinking',
                  params: { conversation: titles.title(row.conversation_id) },
                },
          };
        });
      },
    },
  });
  deps.parts?.onChanged(() => status.changed());
  const taskRow = conn.prepare<
    [string, string],
    { key_n: number; agent: string | null; state: string | null }
  >(`select key_n, assignee_agent_id agent,
      (select name from workflow_states where id = ?) state from tasks where id = ?`);
  const consumer = createActivityConsumer({
    db: k.db,
    cursors: createEventCursors(k),
    clock: k.clock,
    bus: k.bus,
    logger: k.logger,
    titles,
    tools: { toolFinished: (runId) => deps.engineRuns.get().sessionEvents.toolFinished(runId) },
    tasks: {
      find: (taskId, stateId) => {
        const row = taskRow.get(stateId, taskId);
        return row && { key: keyOf(row.key_n), agentId: row.agent, stateName: row.state };
      },
    },
  });
  const facade: LiveFacade = {
    agentsLive: (signal, principal) => agentLive.watch(signal, principal),
    usageToday: () => today.today(),
    statusSnapshot: (principal, focus) => status.view(principal, focus),
    statusWatch: (options) => status.watch(options),
    statusSetFocus: (clientId, focus, principal) => status.setFocus(clientId, focus, principal),
    statusSetVisibility: (clientId, principal, state) =>
      status.setVisibility(clientId, principal, state),
    head: () => k.feed.head(),
  };
  // The tray's counts follow the runs: the feed's append is the wake-up, coalesced to 250 ms.
  const bridge = k.ports.hostBridge;
  let trayTimer: CancelTimer | undefined;
  let trayLast = '';
  const offTray = bridge
    ? k.bus.on('feed.appended', () => {
        if (trayTimer) return;
        trayTimer = k.clock.setTimer(TRAY_COALESCE_MS, () => {
          trayTimer = undefined;
          const activity = deps.activity();
          const killSwitchEngaged = deps.killSwitch.isEngaged();
          const key = JSON.stringify([activity, killSwitchEngaged]);
          if (key === trayLast) return;
          trayLast = key;
          bridge.call('tray.setState', { activity, killSwitchEngaged }).catch((error: unknown) => {
            k.logger.warn('tray update failed', { error });
          });
        });
      })
    : undefined;
  return {
    facade,
    start() {
      if (k.config.safeMode) return;
      try {
        consumer.run();
      } catch (error) {
        k.logger.warn('activity consumer catch-up failed', { error });
      }
    },
    agentLive,
    status,
    today,
    stop() {
      offTray?.();
      trayTimer?.();
      consumer.stop();
      agentLive.stop();
      status.stop();
    },
  };
}

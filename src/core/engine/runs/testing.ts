import type { HoldReason } from '@koda/contracts/entities/session';
import type { Id } from '@koda/contracts/ids';
import type { Principal } from '@koda/contracts/principal';
import { createEventStore, type ChangeFeed, type Db } from '../../db';
import type { FakeClock, IdGenerator, Logger } from '../../kernel';
import { createConversations } from '../conversations/service';
import { fakeAgentDirectory, recordingBus, recordingJobs } from '../testing';
import type { EngineRunsDeps } from './context';
import { createEngineCore } from './module';
import type { RunAgent, RunDriverPort } from './ports';

/**
 * Test-only harness for package S (not exported from `index.ts`): a migrated temp database, the
 * fake clock and ids, the conversations module for DMs, and fakes of every consumed port.
 */

export const PRV_A = 'prv_01J0000000000000000000000A';
export const PRV_B = 'prv_01J0000000000000000000000B';
export const MODEL_A = `${PRV_A}:model-a`;
export const MODEL_B = `${PRV_A}:model-b`;

export interface DriverCall {
  kind: 'start' | 'abort';
  runId: string;
  reason?: string;
}

/** What the harness needs from `migratedTestDb()` (the test passes it in). */
export interface HarnessDb {
  db: Db;
  feed: ChangeFeed;
  clock: FakeClock;
  ids: IdGenerator;
  logger: Logger;
  close(): void;
}

export function engineHarness(
  t: HarnessDb,
  options: {
    globalLimit?: number;
    connectionLimit?: number;
    channels?: EngineRunsDeps['channels'];
    hosts?: EngineRunsDeps['hosts'];
  } = {},
) {
  const directory = fakeAgentDirectory(t.db, t.ids);
  const bus = recordingBus();
  const events = createEventStore({ db: t.db, clock: t.clock, ids: t.ids });
  const conversationsModule = createConversations({
    ...t,
    events,
    directory,
    jobs: recordingJobs(),
    bus,
  });
  const conversations = conversationsModule.service;
  const agents = new Map<string, RunAgent>();
  let killed = false;
  let globalLimit = options.globalLimit ?? 6;
  let autoResume: 'off' | 'safe' = 'safe';
  const connectionLimits = new Map<string, number>();
  let hostLimit = 2;
  const holds = new Map<string, HoldReason>();
  const taintSeeds: [string, string][] = [];
  const driverCalls: DriverCall[] = [];
  const exported: { fileName: string; content: string }[] = [];

  const deps: EngineRunsDeps = {
    db: t.db,
    feed: t.feed,
    events,
    clock: t.clock,
    ids: t.ids,
    logger: t.logger,
    bus,
    bootId: 'boot-1',
    agents: {
      get: (id) => agents.get(id),
      find: (handle) =>
        [...agents.values()].find((a) => a.name.toLowerCase() === handle.toLowerCase()),
    },
    killSwitch: { isEngaged: () => killed },
    taint: { seed: (from, to) => void taintSeeds.push([from, to]) },
    limits: {
      maxConcurrentRuns: (id) => connectionLimits.get(id) ?? options.connectionLimit ?? 4,
      maxOnHost: () => hostLimit,
    },
    settings: { globalLimit: () => globalLimit, autoResume: () => autoResume },
    holds: { blocking: (run) => holds.get(run.agentId) ?? null },
    ...(options.channels ? { channels: options.channels } : {}),
    ...(options.hosts ? { hosts: options.hosts } : {}),
    exportTarget: {
      write: (fileName, content) => {
        exported.push({ fileName, content });
        return Promise.resolve(`/exports/${fileName}`);
      },
    },
  };
  const core = createEngineCore(deps);
  const driver: RunDriverPort = {
    start: (runId) => void driverCalls.push({ kind: 'start', runId }),
    abort: (runId, reason) => void driverCalls.push({ kind: 'abort', runId, reason }),
  };
  core.attachDriver(driver);
  conversationsModule.attachRuns({
    maintaining: (id) => core.ctx.maintenance.has(id),
    nonTerminal: (id) => core.store.nonTerminal(id),
    stopAll(id, principal) {
      for (const run of core.store.nonTerminal(id))
        core.commands.stop({ runId: run.id }, principal);
    },
  });

  const addAgent = (
    name: string,
    patch: Partial<RunAgent> = {},
  ): { agentId: Id<'agt'>; conversationId: Id<'cnv'> } => {
    const agentId = directory.add(name);
    agents.set(agentId, {
      id: agentId,
      name,
      state: 'active',
      taskLimit: 2,
      providerConnectionId: PRV_A,
      modelId: MODEL_A,
      effort: 'medium',
      permissionMode: 'ask',
      ...patch,
    });
    const conversationId = conversations.openDm(agentId).conversation.id;
    return { agentId, conversationId };
  };

  return {
    ...t,
    core,
    ctx: core.ctx,
    conversations,
    bus,
    events,
    driverCalls,
    taintSeeds,
    exported,
    agents,
    addAgent,
    /** A second DM-like conversation of the same agent (a `session` conversation row). */
    extraConversation(agentId: string): Id<'cnv'> {
      const id = t.ids.next('cnv');
      t.db.write((tx) =>
        tx.conn
          .prepare(
            `insert into conversations (id, kind, title, title_source, lead_agent_id, origin,
               created_at, updated_at)
             values (?, 'session', 'S', 'user', ?, 'user', 0, 0)`,
          )
          .run(id, agentId),
      );
      return id;
    },
    channel(leadAgentId: string): Id<'cnv'> {
      const id = t.ids.next('cnv');
      t.db.write((tx) =>
        tx.conn
          .prepare(
            `insert into conversations (id, kind, title, title_source, lead_agent_id, origin,
               created_at, updated_at)
             values (?, 'channel', 'Team', 'user', ?, 'user', 0, 0)`,
          )
          .run(id, leadAgentId),
      );
      return id;
    },
    /** An automation row, and the envelope its runs reach the engine with. */
    automation(kind: 'aut' | 'rtn' = 'aut') {
      const automationId = kind === 'aut' ? t.ids.next('aut') : t.ids.next('rtn');
      t.db.write((tx) =>
        tx.conn
          .prepare(
            `insert into automations (id, owner_kind, name, prompt, trigger_kind, webhook_token,
               overlap, created_at, updated_at) values (?, ?, 'Hook', 'Go', 'webhook', ?, 'queue', 0, 0)`,
          )
          .run(automationId, kind === 'aut' ? 'workspace' : 'agent', automationId),
      );
      return {
        kind: 'automation' as const,
        automationId,
        automationRunId: t.ids.next('arn'),
        principal: `webhook:${automationId}` as const,
        chainDepth: 0,
      };
    },
    send(conversationId: string, text: string, principal: Principal = 'local-desktop', extra = {}) {
      return core.send(
        {
          conversationId: conversationId as Id<'cnv'>,
          text,
          uploadIds: [],
          delivery: 'queue',
          ...extra,
        },
        principal,
      );
    },
    status: (runId: string) =>
      t.db.conn.prepare('select status from runs where id = ?').pluck().get(runId) as string,
    run: (runId: string) =>
      t.db.conn.prepare('select * from runs where id = ?').get(runId) as Record<string, unknown>,
    engage(on: boolean) {
      killed = on;
    },
    setAutoResume(value: 'off' | 'safe') {
      autoResume = value;
    },
    setGlobalLimit(n: number) {
      globalLimit = n;
    },
    setHostLimit(n: number) {
      hostLimit = n;
    },
    setConnectionLimit(id: string, n: number) {
      connectionLimits.set(id, n);
    },
    hold(agentId: string, reason: HoldReason | null) {
      if (reason) holds.set(agentId, reason);
      else holds.delete(agentId);
    },
  };
}

export type EngineHarness = ReturnType<typeof engineHarness>;

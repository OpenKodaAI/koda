import { createChannels } from '../channels';
import { joinConversation } from '../channels/join';
import { DEFAULT_CHANNEL_LIMITS, type ChannelHooks } from '../channels/ports';
import { createExternalDelivery } from '../sessions/external';
import { createDeliveries } from '../messages/deliver';
import { createWorkRuns } from '../queue/work-run';
import type { Principal } from '@koda/contracts/principal';
import type { SendInput } from '@koda/contracts/rpc/sessions';
import { createSessionLog } from '../log/log';
import { projectEvent } from '../messages/projector';
import { createFailedAnswer } from '../messages/failed';
import { createMessageWriter } from '../messages/writer';
import { send } from '../queue/send';
import { createScheduler } from '../scheduler/scheduler';
import { createMirrors } from '../mirror';
import { createLiveHub } from '../streams/hub';
import { createRunCommands } from './commands';
import { createEngineCtx, type EngineCtx, type EngineRunsDeps } from './context';
import {
  createRunRegistry,
  createToolFinishedRead,
  liveFactsForAgent,
  liveFactsForAgents,
} from './live';
import type {
  EngineRunControl,
  HoldProbe,
  LiveFacts,
  RunDriverPort,
  RunStore,
  RunTransitions,
  Scheduler,
} from './ports';
import { NON_TERMINAL_SQL, readRun, toRunView, type RunRow } from './rows';
import { createRunTransitions } from './transitions';

/**
 * The M3 engine core (package S): the session log and its projector, the run state machine, the
 * scheduler, the message writer and the run commands, wired once. The facade (`facade.ts`) and the
 * offered ports are views of this object.
 */
export function createEngineCore(deps: EngineRunsDeps) {
  const hub = createLiveHub(deps.clock);
  const log = createSessionLog({
    ...{ db: deps.db, clock: deps.clock, hub },
    project: projectEvent,
    logged: deps.onLogged,
  });
  let driver: RunDriverPort | undefined;
  const late: { scheduler?: Scheduler; channels?: ChannelHooks } = {};
  const ctx: EngineCtx = createEngineCtx(deps, {
    hub,
    log,
    driver: () => driver,
    channels: () => late.channels,
    appendIn: (...args) => writer.appendIn(...args),
    updateIn: (...args) => writer.updateIn(...args),
    answerFailed: (...args) => answerFailed(...args),
    work: {
      row: (...args) => writer.work.row(...args),
      remove: (...args) => writer.work.remove(...args),
      next: (...args) => writer.work.next(...args),
      close: (...args) => writer.work.close(...args),
      reopen: (...args) => writer.work.reopen(...args),
    },
    poke: (tx) => {
      if (tx) tx.afterCommit(() => late.scheduler?.poke());
      else late.scheduler?.poke();
    },
  });
  const external = createExternalDelivery(ctx);
  const work = createWorkRuns(ctx);
  const deliveries = createDeliveries(ctx, deps.join ?? joinConversation);
  ctx.onFinished = (runId) => {
    external.finish(runId);
    deps.onFinished?.(runId);
  };
  const transitions: RunTransitions = createRunTransitions(ctx);
  const sched = createScheduler(ctx, transitions, () => channels.tick());
  late.scheduler = sched;
  const writer = createMessageWriter(ctx);
  const answerFailed = createFailedAnswer(ctx, writer.completeRun);
  const registry = createRunRegistry(ctx);
  const commands = createRunCommands({
    ctx,
    transitions,
    completeRun: (runId, status, tx) => writer.completeRun(runId, status, tx),
  });

  const channels = createChannels(ctx, {
    limits: () => DEFAULT_CHANNEL_LIMITS,
    wrap: (_source, text) => text,
    ...deps.channels,
    work,
    deliveries,
    transitions,
    updateIn: (...args) => writer.updateIn(...args),
    completeRun: (runId, status, tx) => writer.completeRun(runId, status, tx),
    commands: () => commands,
  });
  late.channels = channels.hooks;

  const store: RunStore = {
    view(runId) {
      const row = readRun(ctx.db, runId);
      return row ? toRunView(ctx.db, row) : undefined;
    },
    nonTerminal(conversationId) {
      const rows = ctx.db.conn
        .prepare(
          `select * from runs where conversation_id = ? and status in ${NON_TERMINAL_SQL}
            order by queue_ord`,
        )
        .all(conversationId) as RunRow[];
      return rows.map((row) => ({
        ...toRunView(ctx.db, row),
        ...(channels.hooks.waits(row.id) ? { listening: true as const } : {}),
      }));
    },
  };

  const liveFacts: LiveFacts = {
    forAgent: (agentId) => liveFactsForAgent(ctx, agentId),
    forAgents: (agentIds) => liveFactsForAgents(ctx, agentIds),
  };

  const runControl: EngineRunControl = {
    activeRuns(agentId) {
      return ctx.db.conn
        .prepare(`select count(*) from runs where agent_id = ? and status in ${NON_TERMINAL_SQL}`)
        .pluck()
        .get(agentId) as number;
    },
    cancelRuns(agentId, tx) {
      const ids = ctx.db.conn
        .prepare(`select id from runs where agent_id = ? and status in ${NON_TERMINAL_SQL}`)
        .pluck()
        .all(agentId) as string[];
      for (const id of ids) commands.stop({ runId: id }, 'system', tx);
    },
  };

  return {
    ctx,
    external,
    work,
    deliveries,
    hub,
    log,
    transitions,
    mirrors: createMirrors(ctx),
    scheduler: {
      ...sched,
      start() {
        external.start();
        sched.start();
      },
      stop() {
        sched.stop();
        external.stop();
      },
    },
    writer,
    registry,
    commands,
    channels,
    store,
    liveFacts,
    runControl,
    toolEvents: createToolFinishedRead(ctx),
    send: (input: SendInput, principal: Principal) =>
      send(ctx, transitions, () => sched.pass(), input, principal),
    attachDriver(next: RunDriverPort | undefined) {
      driver = next;
    },
    /** L06 §4.2: the hold conditions other modules own, read at dispatch and every pass. */
    attachHolds(probe: HoldProbe | undefined) {
      if (probe) ctx.holds = probe;
      else delete ctx.holds;
    },
  };
}

export type EngineCore = ReturnType<typeof createEngineCore>;

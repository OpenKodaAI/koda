import type { TeamServices } from '@koda/contracts/rpc/connection-service';
import { createEventCursors, createWorkEvents } from '../../db';
import type { ChannelsDeps, EngineRuns } from '../../engine';
import { askedByHost } from '../../hosts';
import type { ModelPolicy } from '../../model-policy';
import type { Secrets } from '../../secrets';
import { envelopeId, wrapUntrusted, type ToolsModule } from '../../tools';
import { cryptoRandom } from './runner-tools';
import type { Kernel } from './types';

/**
 * Channels and workers (L19) over the real settings, model policy and automations. The module is
 * part of the engine; this file gives it what other modules own, and offers it to them.
 */

export function channelDeps(
  k: Kernel,
  deps: {
    policy: Pick<ModelPolicy, 'isReachable'>;
    redactor: Secrets['redactor'];
    installed?: ChannelsDeps['installed'];
    listen?: ChannelsDeps['listen'];
  },
): ChannelsDeps {
  const limit = (key: string) => {
    const value = k.settings.get(key);
    return typeof value === 'number' ? value : undefined;
  };
  // Only a person's own words name a target (§5.4); an agent can write the prompt of a routine. The
  // host that began a run tells about the firing only at its end (L24b §5.28 step 5).
  const prompt = k.db.conn
    .prepare(
      `select a.prompt from automation_runs r join automations a on a.id = r.automation_id
        where r.id = @automation_run_id and a.author_kind = 'user'
       union all
       select a.prompt from host_runs h join runs r on r.id = h.run_id
         join conversations c on c.id = r.conversation_id join automations a on a.id = c.automation_id
        where h.run_id = @root_run_id and h.kind = 'autonomous' and a.author_kind = 'user'`,
    )
    .pluck();
  return {
    limits: () => ({
      assignmentsPerRequest: limit('channels.assignmentsPerRequest') ?? 8,
      activePerConversation: limit('channels.activePerConversation') ?? 2,
      maxDepth: limit('channels.maxDepth') ?? 2,
      delegatesPerRun: limit('channels.delegatesPerRun') ?? 8,
    }),
    wrap: (source, text) =>
      wrapUntrusted(text, { id: envelopeId(cryptoRandom), source, origin: null }),
    isReachable: (from, to, agentId) => deps.policy.isReachable(from, to, agentId),
    automationPrompt: ({ automation_run_id, root_run_id }) =>
      (prompt.get({ automation_run_id, root_run_id }) as string | undefined) ?? null,
    askedByHost: askedByHost(k.db),
    ...(deps.installed ? { installed: deps.installed } : {}),
    redact: (text) => deps.redactor.redact(text).text,
    listens: () => k.settings.get('channels.everyoneListens') !== false,
    ...(deps.listen ? { listen: deps.listen } : {}),
  };
}

export function buildChannels(k: Kernel, deps: { runs: EngineRuns; tools: ToolsModule }) {
  const { channels } = deps.runs;
  const { members, workers } = channels;
  deps.tools.registerWork(channels.tools);
  const events = createWorkEvents({
    db: k.db,
    clock: k.clock,
    cursors: createEventCursors({ db: k.db, clock: k.clock }),
    onFeedAppended: (handler) => k.bus.on('feed.appended', () => handler()),
    warn: (message, fields) => k.logger.warn(message, fields),
  });
  events.consume({
    name: 'channels',
    events: ['agent.deleted'],
    handle: (_event, tx) => members.repair(tx),
    rebuild: (tx) => members.repair(tx),
  });

  const services: Pick<TeamServices, 'channels' | 'workers'> = {
    channels: {
      members: ({ conversationId }) => members.list(conversationId),
      create: (input, { principal }) => members.create(input, principal),
      addMember: (input, { principal }) => members.add(input, principal),
      removeMember: (input, { principal }) => members.remove(input, principal),
      setLead: (input, { principal }) => members.setLead(input, principal),
    },
    workers: {
      list: (input) => workers.list(input),
      stop: ({ workerId }, { principal }) => workers.stop(workerId, principal),
      continue: ({ workerId, text }, { principal }) => workers.continue(workerId, text, principal),
      reassign: ({ workerId, agentId }, { principal }) =>
        workers.reassign(workerId, agentId, principal),
      cancel: ({ workerId }, { principal }) => workers.cancel(workerId, principal),
    },
  };
  return {
    services,
    /** After the runs were recovered and before anything is dispatched. */
    recover: () => channels.recompute(),
    start: () => events.start(),
    stop: () => events.stop(),
  };
}

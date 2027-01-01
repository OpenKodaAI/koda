import type { HostWay } from '@koda/contracts/entities/automations';
import type { AutomationServices } from '@koda/contracts/rpc/connection-service';
import type { WriteTx } from '../../db';
import type { EngineRuns } from '../../engine';
import { API_SOURCES, type HostLending } from '../../integrations';
import type { createKnowledge } from '../../knowledge';
import type { ModelPolicyModule } from '../../model-policy';
import type { AutomationsDeps } from '../../work/automations';
import {
  createHostWork,
  noHosts,
  type HostSeam,
  type HostWork,
  type HostWorkDeps,
} from '../../work/hosts';
import type { EventReceivers } from '../../work/intake';
import { late } from './late';
import type { buildAutomations } from './m7-automations';
import type { buildEvents } from './m7-events';
import type { DefinitionDeps } from './m5-operations';
import { homeTools, type HomeParts } from './m7-host-home';
import type { Kernel } from './types';

/**
 * Automations and callers on a host (L18 §5.13, L19 §5.4) over the rest of the Core. The owner of
 * hosts is M10's. Until then there is none, and nothing of this runs.
 */

export interface HostsOwner {
  seam(k: Kernel): HostSeam;
  /** Once, before anything starts. */
  bind(work: HostWork): void;
}

type Hosts = { elsewhere: AutomationsDeps['elsewhere']; receivers: EventReceivers };

interface AgentRow {
  state: string;
  rev: number;
}

/** The account keeps no automation here: it works there, or its tools wait for this computer. */
const GOES: ReadonlySet<HostWay> = new Set(['grant', 'copy', 'here']);
type Used = { id: string; accountId: string };

export function buildHosts(k: Kernel, owner: HostsOwner | undefined) {
  if (!owner) return undefined;
  const { conn } = k.db;
  const seam = owner.seam(k);
  const work = late<HostWork>('hosts');
  let off = () => {};

  const agent = conn.prepare<[string], AgentRow>('select state, rev from agents where id = ?');
  const used = conn.prepare<[string], Used>(
    `select a.integration_id as id, a.id as accountId from integration_accounts a
       join integration_account_agents l on l.account_id = a.id and l.agent_id = ?
       join integration_grants g on g.integration_id = a.integration_id and g.agent_id = l.agent_id
      where g.access <> 'off' and a.status = 'connected' order by a.integration_id, a.name, a.id`,
  );
  const works = conn
    .prepare("select 1 from integration_accounts where id = ? and status = 'connected'")
    .pluck();

  function note(
    runs: EngineRuns,
    tx: WriteTx,
    { conversationId, host, at }: Parameters<HostWorkDeps['note']>[1],
  ): void {
    const place = tx.conn
      .prepare<[string], { sessionId: string; ord: number }>(
        `select s.id as sessionId, (select coalesce(max(ord), 0) + 1 from messages
                                     where conversation_id = s.conversation_id) as ord
           from sessions s where s.conversation_id = ? and s.status = 'active'
            and s.sync_state is null`,
      )
      .get(conversationId);
    if (!place) return;
    const messageId = k.ids.next('msg');
    runs.log.append(tx, place.sessionId, {
      type: 'message.created',
      principal: 'system',
      messageId,
      payload: {
        messageId,
        ord: place.ord,
        author: { kind: 'system' },
        blocks: [],
        notice: {
          kind: 'run',
          key: 'automations.ran_on_host',
          params: { host, at: new Date(at).toISOString() },
        },
      },
    });
  }

  const hosts: Hosts = {
    elsewhere: {
      fires: (...args) => work.get().elsewhere.fires(...args),
      changed: (...args) => work.get().elsewhere.changed(...args),
      start: (...args) => work.get().elsewhere.start(...args),
      view: (...args) => work.get().elsewhere.view(...args),
      webhook: (...args) => work.get().elsewhere.webhook(...args),
    },
    receivers: {
      base: (receiver) => work.get().receivers.base(receiver),
      wanted: () => work.get().receivers.wanted(),
    },
  };

  return {
    ...hosts,
    /** When the modules that it reads exist. */
    connect(
      parts: HomeParts & {
        automations: ReturnType<typeof buildAutomations>;
        intake: ReturnType<typeof buildEvents>;
        knowledge: Pick<ReturnType<typeof createKnowledge>, 'onHosts' | 'offers'>;
        lending: Pick<HostLending, 'onHost'>;
        servers: Pick<DefinitionDeps, 'approved'>;
        policy: Pick<ModelPolicyModule, 'fallbacks'>;
      },
    ): void {
      const { automations, intake, runs, memory, knowledge, lending } = parts;
      const triggerOf = (source: string, accountId: string, hostId: string) =>
        lending.onHost(
          { id: source, accountId, hostId },
          API_SOURCES.has(source) ? 'events' : 'tools',
        );
      const made = createHostWork({
        db: k.db,
        clock: k.clock,
        feed: k.feed,
        meta: k.meta,
        logger: k.logger.child({ module: 'hosts' }),
        events: k.events,
        domainBus: k.domainBus,
        seam,
        automations: automations.handOver,
        intake: intake.handOver,
        agents: {
          get(id) {
            const row = agent.get(id);
            if (!row || row.state === 'deleting') return undefined;
            const state = row.state === 'archived' || row.state === 'paused' ? row.state : 'active';
            return { state, version: row.rev.toString() };
          },
          mentioned: runs.channels.mentioned,
          memories: (id, audience) => (agent.get(id) ? memory.snapshot(id, audience).entries : []),
          knowledge: knowledge.onHosts,
          knowledgeOffers: knowledge.offers,
          keptAccounts: (agentId, hostId) =>
            used
              .all(agentId)
              .filter((one) => !GOES.has(lending.onHost({ ...one, hostId }, 'tools').way))
              .map(({ accountId }) => accountId),
          accounts(agentId, hostId, watched) {
            const rows = new Map(
              used.all(agentId).map((one) => [
                one.accountId,
                {
                  ...{ integrationId: one.id, accountId: one.accountId },
                  ...lending.onHost({ ...one, hostId }, 'tools'),
                },
              ]),
            );
            // The trigger may follow an account that the agent cannot use, or needs more of one.
            for (const { source, accountId } of watched) {
              const known = rows.get(accountId);
              if (known && !GOES.has(known.way)) continue;
              const way = triggerOf(source, accountId, hostId);
              if (known === undefined || !GOES.has(way.way))
                rows.set(accountId, { integrationId: source, accountId, ...way });
            }
            return [...rows.values()];
          },
          servers: (agentId, hostId) => [
            ...new Set(
              [...parts.servers.approved({ scope: { agentId } })].flatMap(({ server }) =>
                server.integration_id === null && server.host_id !== hostId ? [server.name] : [],
              ),
            ),
          ],
          fallbacks: (agentId) => parts.policy.fallbacks(agentId).map(({ modelId }) => modelId),
        },
        accountOnHosts: ({ source, accountId, hostId }) =>
          works.get(accountId) === 1 && GOES.has(triggerOf(source, accountId, hostId).way),
        receivers: { sync: intake.refresh },
        home: homeTools(k, parts),
        note: (tx, input) => {
          note(runs, tx, input);
        },
      });
      work.set(made);
      owner.bind(made);
    },
    start(): void {
      work.get().start();
      const changed = conn.prepare(
        `select 1 from change_feed where change_seq > ?
          and topic in ('agents', 'agent', 'memory', 'skills', 'knowledge', 'repos', 'integrations')
          limit 1`,
      );
      let head = k.feed.head();
      off = k.bus.on('feed.appended', (event) => {
        const prior = head;
        head = event.head;
        if (changed.get(prior)) work.get().refresh();
      });
    },
    stop: () => {
      off();
    },
    work,
    /** `hosts.takeOverAutomation`. The person accepted that both sides may fire for a while. */
    takeOver(automationId: string) {
      work.get().takeOver(automationId);
      return { value: { ok: true as const }, changeSeq: k.feed.head() };
    },
  };
}
export type HostsArea = NonNullable<ReturnType<typeof buildHosts>>;

/** `automations.installOnHost` and `uninstallFromHost` next to what the automations serve. */
export function hostServices(
  k: Kernel,
  services: AutomationServices,
  hosts: ReturnType<typeof buildHosts>,
): AutomationServices {
  const done = <T>(value: T) => ({ value, changeSeq: k.feed.head() });
  return {
    ...services,
    automations: {
      ...services.automations,
      hostCopies: ({ id, hostId }) => (hosts ? hosts.work.get().copies(id, hostId) : noHosts()),
      installOnHost: async ({ id, hostId, copyKnowledge }) =>
        done(
          hosts
            ? await hosts.work.get().install({ automationId: id, hostId, copyKnowledge })
            : noHosts(),
        ),
      uninstallFromHost: ({ id }) => done(hosts ? hosts.work.get().uninstall(id) : noHosts()),
    },
  };
}

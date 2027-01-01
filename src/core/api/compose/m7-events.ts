import { randomBytes } from 'node:crypto';
import type { AutomationServices } from '@koda/contracts/rpc/connection-service';
import type { EventIntakeDeps, SourceDefinition } from '../../work/intake';
import { createEventIntake, eventNames, KeySetSchema } from '../../work/intake';
import { fetchGoogleKeys } from '../../integrations';
import type { Secrets } from '../../secrets';
import type { Storage } from '../../storage';
import type { buildAutomations } from './m7-automations';
import type { buildCode } from './m6-code';
import type { buildConnections } from './m5-connections';
import { eventAccess } from './m7-event-access';
import {
  eventAccounts,
  eventPayloads,
  eventRuns,
  intakeSettings,
  subscriptionSecrets,
} from './m7-event-ports';
import { kodaFacts } from './m7-koda-facts';
import { eventSources, repositoriesOf } from './m7-event-sources';
import type { Kernel } from './types';

/** The event intake over the rest of the Core (L18 §5.7). */

const token = () => randomBytes(32).toString('base64url');

export interface EventParts {
  secrets: Secrets;
  storage: Storage;
  connections: ReturnType<typeof buildConnections>;
  code: ReturnType<typeof buildCode>;
  /** The task links that follow a resource. */
  links: EventIntakeDeps['links'];
  receivers?: EventIntakeDeps['receivers'];
}

/** The sources first: automations ask for their names before the intake can start runs with them. */
export function buildEventSources(
  k: Kernel,
  { secrets, connections, code }: Omit<EventParts, 'links' | 'receivers'>,
) {
  const accounts = eventAccounts(k);
  const access = eventAccess(k, accounts, secrets, connections.knowledge);
  const sources: SourceDefinition[] = eventSources(
    { source: code.forge.events.source, repositories: repositoriesOf(k, code.forgeTarget) },
    access,
  );
  return { access, accounts, sources, names: eventNames(sources) };
}

export function buildEvents(
  k: Kernel,
  parts: EventParts,
  { accounts, sources, names }: ReturnType<typeof buildEventSources>,
  automations: ReturnType<typeof buildAutomations>,
  chats: NonNullable<EventIntakeDeps['chats']>,
) {
  const runs = eventRuns(k);
  const intake = createEventIntake({
    db: k.db,
    clock: k.clock,
    ids: k.ids,
    feed: k.feed,
    publisher: { events: k.events, domainBus: k.domainBus },
    logger: k.logger.child({ module: 'intake' }),
    meta: k.meta,
    settings: intakeSettings(k),
    sources,
    chats,
    accounts,
    automations: automations.external,
    links: parts.links,
    receivers: parts.receivers,
    runs,
    koda: kodaFacts(k, runs),
    payloads: eventPayloads(k, parts.storage.blobs),
    secrets: subscriptionSecrets(parts.secrets, token),
    listener: automations.listener,
    token,
    workEvents: automations.workEvents,
    googleKeys: async () =>
      KeySetSchema.parse(
        await fetchGoogleKeys({
          transport: parts.connections.knowledge.transport,
          clock: k.clock,
        }),
      ),
  });
  names.path = intake.pathOf;
  // What is wanted follows from triggers, accounts and settings. All of them say so in the feed.
  const changed = k.db.conn.prepare(
    `select 1 from change_feed where change_seq > ?
      and topic in ('automations', 'integration', 'integrations', 'settings', 'taskSources') limit 1`,
  );
  let head = k.feed.head();
  const off = [
    k.bus.on('feed.appended', (event) => {
      const prior = head;
      head = event.head;
      if (changed.get(prior)) intake.refresh();
    }),
    // Events of an account are hints. Its state is compared after a sleep as well (R4110).
    k.bus.on('power.resumed', intake.refresh),
  ];
  return {
    ...intake,
    async stop() {
      for (const end of off.splice(0)) end();
      await intake.stop();
    },
    /** Whether anything reads the events of this app. */
    reads: (source: string) =>
      sources.some((known) => known.source === source && known.adapter !== undefined),
    eventCatalog: () => intake.catalog(),
  };
}

/** `automations.eventCatalog` and `eventSubscriptions.*` next to what the automations serve. */
export const eventServices = (
  services: AutomationServices,
  intake: ReturnType<typeof buildEvents>,
): AutomationServices => ({
  ...services,
  automations: { ...services.automations, eventCatalog: intake.eventCatalog },
  eventSubscriptions: intake.service,
});

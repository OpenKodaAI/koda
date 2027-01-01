import type { EventTrigger } from '../automations';
import type {
  AccountFacts,
  EventIntakeDeps,
  EventInterest,
  EventResource,
  SourceDefinition,
} from './ports';
import { resourceKey } from './rows';

/** Who wants which resource (L18 §5.7.2). One entry per resource, whoever asks for it. */

export interface Interest extends EventResource, EventInterest {
  events: Set<string>;
  queries: string[];
  /** A trigger that takes no webhook asks for the full polling pace. */
  pollOnly: boolean;
  automationIds: string[];
  taskLinkIds: string[];
}

export interface ResolvedTrigger extends EventTrigger {
  accountId: string;
}

type Deps = Pick<EventIntakeDeps, 'accounts' | 'automations' | 'links' | 'sources'>;

export function createInterests(deps: Deps) {
  const sources = new Map(deps.sources.map((source) => [source.source, source]));

  /** The account of a trigger: its own, or the default one of the integration. */
  function accountOf({ source, accountId }: EventTrigger): AccountFacts | undefined {
    if (accountId !== null) return deps.accounts.get(accountId);
    const all = deps.accounts.list().filter((account) => account.integrationId === source);
    return all.find((account) => account.isDefault) ?? all[0];
  }

  /** `eventSeq`: also those that a stored event still meets, although they left meanwhile. */
  function triggers(eventSeq?: number): ResolvedTrigger[] {
    return deps.automations.triggers(eventSeq).flatMap((trigger) => {
      const account = accountOf(trigger);
      return account ? [{ ...trigger, accountId: account.id }] : [];
    });
  }

  const resourcesOf = (
    definition: SourceDefinition,
    { accountId, event, scope }: ResolvedTrigger,
  ) => definition.resources?.(accountId, event, scope) ?? [];

  function all(): Map<string, Interest> {
    const found = new Map<string, Interest>();
    const at = (resource: EventResource): Interest => {
      const key = resourceKey(resource);
      const interest = found.get(key) ?? {
        source: resource.source,
        accountId: resource.accountId,
        resource: resource.resource,
        events: new Set<string>(),
        queries: [],
        pollOnly: false,
        automationIds: [],
        taskLinkIds: [],
      };
      found.set(key, interest);
      return interest;
    };
    for (const trigger of triggers()) {
      const definition = sources.get(trigger.source);
      if (!definition) continue;
      for (const resource of resourcesOf(definition, trigger)) {
        const interest = at({ source: trigger.source, accountId: trigger.accountId, resource });
        interest.events.add(trigger.event);
        interest.pollOnly ||= trigger.delivery === 'poll';
        interest.automationIds.push(trigger.automationId);
        const query = trigger.scope?.query;
        if (query && !interest.queries.includes(query)) interest.queries.push(query);
      }
    }
    for (const link of deps.links.interests()) {
      const interest = at(link);
      for (const event of link.events) interest.events.add(event);
      if (link.linkId !== null) interest.taskLinkIds.push(link.linkId);
    }
    return found;
  }

  return {
    sourceOf: (source: string) => sources.get(source),
    triggers,
    all,
    /** What one trigger watches, also while it is off. Undefined without an account. */
    targetsOf(trigger: EventTrigger): EventResource[] | undefined {
      const definition = sources.get(trigger.source);
      const account = accountOf(trigger);
      if (!definition || !account) return undefined;
      const resolved = { ...trigger, accountId: account.id };
      return resourcesOf(definition, resolved).map((resource) => ({
        source: trigger.source,
        accountId: account.id,
        resource,
      }));
    },
    /** The resources that one automation watches. `eventSeq` as above. */
    watchedBy(automationId: string, eventSeq?: number): (EventResource & { events: string[] })[] {
      return triggers(eventSeq)
        .filter((trigger) => trigger.automationId === automationId)
        .flatMap((trigger) => {
          const { source, accountId, event } = trigger;
          const definition = sources.get(source);
          return definition
            ? resourcesOf(definition, trigger).map((resource) => ({
                source,
                accountId,
                resource,
                events: [event],
              }))
            : [];
        });
    },
    of: (resource: EventResource) => all().get(resourceKey(resource)),
    /** Whether a trigger watches the resource an event happened in. `*` stands for all of a kind. */
    covers(trigger: ResolvedTrigger, resource: string): boolean {
      const definition = sources.get(trigger.source);
      return (
        definition !== undefined &&
        resourcesOf(definition, trigger).some(
          (watched) =>
            watched === resource ||
            (watched.endsWith('*') && resource.startsWith(watched.slice(0, -1))),
        )
      );
    },
  };
}

export type Interests = ReturnType<typeof createInterests>;

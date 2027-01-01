import type { EventCatalogSource } from '@koda/contracts/entities/event-sources';
import type { AutomationsDeps } from '../automations';
import type { EventIntakeDeps, SourceDefinition } from './ports';

/** `automations.eventCatalog` and the names a trigger may use, from one table (L18 §5.7.1). */

export const KODA_SOURCE: SourceDefinition = {
  source: 'koda',
  paths: { poll: false, webhook: false },
  events: [
    { name: 'task.created', fields: ['status', 'agent'], scope: null },
    { name: 'task.status_changed', fields: ['status', 'from', 'agent'], scope: null },
    { name: 'task.assigned', fields: ['status', 'agent'], scope: null },
    { name: 'run.failed', fields: ['agent'], scope: null },
    { name: 'automation.run_failed', fields: ['automation', 'code'], scope: null },
    { name: 'integration.account_expired', fields: ['integration', 'account'], scope: null },
  ],
};

/** For the automations: the names a trigger and its filter may use. */
export function eventNames(sources: readonly SourceDefinition[]): AutomationsDeps['events'] {
  const all = [KODA_SOURCE, ...sources];
  const find = (source: string, event: string) =>
    all.find((known) => known.source === source)?.events.find(({ name }) => name === event);
  return {
    knows(source, event) {
      const definition = all.find((known) => known.source === source);
      return definition?.anyEvent === true || find(source, event) !== undefined;
    },
    fields: (source, event) => find(source, event)?.fields ?? [],
  };
}

export function createCatalog({
  sources,
  accounts,
}: Pick<EventIntakeDeps, 'sources' | 'accounts'>) {
  const all = [KODA_SOURCE, ...sources];

  /** Every source of the table, also one that lacks something: the picker says what. */
  function list(): EventCatalogSource[] {
    const known = accounts.list();
    return all.map((definition): EventCatalogSource => {
      const own = known.filter(({ integrationId }) => integrationId === definition.source);
      const needs =
        definition.source === 'koda'
          ? undefined
          : own.length === 0
            ? 'account'
            : own
                .map(({ id }) => definition.needs?.(id))
                .reduce((least, need) => (least === undefined ? least : need));
      return {
        source: definition.source,
        accountIds: own.map(({ id }) => id as EventCatalogSource['accountIds'][number]),
        paths: definition.paths,
        ...(needs === undefined ? {} : { needs }),
        ...(definition.changesFromSecondObservation ? { changesFromSecondObservation: true } : {}),
        events: definition.events.map(({ name, fields, scope }) => ({
          name,
          fields: [...fields],
          scope,
        })),
      };
    });
  }
  return list;
}

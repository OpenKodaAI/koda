import {
  EVENT_CATALOGUE,
  parseEventPayload,
  shouldStoreEvent,
  type EventName,
  type EventPayload,
} from '@koda/contracts/events';
import { KodaError } from './errors';
import { createEventBus, type EventBus } from './event-bus';

/**
 * The typed domain bus (L00 §4.6, M2 breakdown §2.3): the in-process channel for the catalogue's
 * bus-only payloads, emitted after the producing transaction commits. Stored
 * events go through `events.emit` (L18), which writes the row; this bus never persists anything.
 * Every payload is parsed against its catalogue schema before delivery, so a producer cannot hand
 * a consumer an unchecked shape.
 */

type Catalogue = typeof EVENT_CATALOGUE;

/** Names of the catalogue's bus-only events. */
export type BusEventName = {
  [N in EventName]: Catalogue[N]['stored'] extends true ? never : N;
}[EventName];

export type DomainEvents = { [N in BusEventName]: EventPayload<N> };

export type DomainBus = EventBus<DomainEvents>;

/** True for a catalogue name that can have bus-only payloads. */
export function isBusEventName(name: string): name is BusEventName {
  return Object.hasOwn(EVENT_CATALOGUE, name) && EVENT_CATALOGUE[name as EventName].stored !== true;
}

/**
 * A bus that validates every payload on `emit`: a payload outside its catalogue schema is a
 * producer bug, throws `core.internal` (issue paths only, no values) and reaches no handler.
 * Handler errors go to `onError` and do not stop the other handlers.
 */
export function createDomainBus(
  onError: (error: unknown, name: BusEventName) => void = () => {},
): DomainBus {
  const inner = createEventBus<DomainEvents>(onError);
  return {
    on: inner.on,
    next: inner.next,
    emit(name, payload) {
      const parsed = parseEventPayload(name, payload);
      if (!parsed.success) {
        const paths = parsed.error.issues.map((i) => i.path.join('.') || '(root)').join(', ');
        throw new KodaError('core.internal', { detail: `invalid ${name} payload at ${paths}` });
      }
      if (shouldStoreEvent(name, parsed.data))
        throw new KodaError('core.internal', { detail: `durable event ${name} on bus` });
      inner.emit(name, parsed.data as DomainEvents[typeof name]);
    },
  };
}

import {
  EVENT_CATALOGUE,
  EVENT_PAYLOAD_MAX_BYTES,
  isAuditEvent,
  parseEventPayload,
  shouldStoreEvent,
  type EventName,
  type EventPayload,
} from '@koda/contracts/events';
import type { Principal } from '@koda/contracts/principal';
import { isBusEventName, KodaError, type DomainBus, type DomainEvents } from '../kernel';
import type { DomainEventInput, EventStore, WriteTx, JsonValue } from './ports';

export interface EventPublisher {
  events: EventStore;
  domainBus: DomainBus;
}

export function publishEvent<N extends EventName>(
  deps: EventPublisher,
  tx: WriteTx,
  name: N,
  principal: Principal,
  payload: EventPayload<N>,
  entity?: { entityKind: string; entityId: string } & Pick<DomainEventInput, 'runId' | 'origin'>,
): void {
  // A name from outside the types is refused, and not repeated in the error (L18 §5.11).
  if (!Object.hasOwn(EVENT_CATALOGUE, name)) throw new KodaError('events.unknown_name');
  const parsed = parseEventPayload(name, payload);
  if (!parsed.success || Buffer.byteLength(JSON.stringify(parsed.data)) > EVENT_PAYLOAD_MAX_BYTES) {
    throw new KodaError('core.internal', { detail: `invalid ${name} payload` });
  }
  if (shouldStoreEvent(name, parsed.data)) {
    deps.events.append(tx, {
      name,
      principal,
      payload: parsed.data as Record<string, JsonValue>,
      audit: isAuditEvent(name, principal),
      ...entity,
    });
    return;
  }
  if (!isBusEventName(name)) throw new KodaError('core.internal', { detail: 'unknown bus event' });
  const eventName: keyof DomainEvents = name;
  tx.afterCommit(() =>
    deps.domainBus.emit(eventName, parsed.data as DomainEvents[typeof eventName]),
  );
}

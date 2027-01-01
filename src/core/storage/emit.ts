import {
  EVENT_PAYLOAD_MAX_BYTES,
  isAuditEvent,
  parseEventPayload,
  type EventName,
  type EventPayload,
} from '@koda/contracts/events';
import type { Principal } from '@koda/contracts/principal';
import type { EventStore, JsonValue, WriteTx } from '../db';
import { KodaError } from '../kernel';

/** Storage events this module writes (L02 §3). */
export type StorageEventName = Extract<EventName, `storage.${string}`>;

/**
 * Validates a payload against the event catalogue and appends it in `tx` (audit flag from the
 * catalogue). An invalid or oversized payload is a programming error: `core.internal`.
 */
export function emitEvent<N extends StorageEventName>(
  events: EventStore,
  tx: WriteTx,
  name: N,
  payload: EventPayload<N>,
  principal: Principal = 'system',
): void {
  const parsed = parseEventPayload(name, payload);
  const bytes = JSON.stringify(payload).length;
  if (!parsed.success || bytes > EVENT_PAYLOAD_MAX_BYTES) {
    throw new KodaError('core.internal', { detail: `invalid payload for ${name}` });
  }
  events.append(tx, {
    name,
    principal,
    payload: parsed.data as Record<string, JsonValue>,
    audit: isAuditEvent(name, principal),
  });
}

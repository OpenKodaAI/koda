import {
  SESSION_EVENT_PAYLOADS,
  SESSION_EVENT_VERSION,
  type SessionEventType,
  type SessionEventUpcasterTable,
} from '@koda/contracts/entities/session-events';

/**
 * Upcasters of the session log (L06 §5.9 "Versioning"): `(type, v) → (type, v + 1)`, applied on
 * read; rows are never rewritten for a version change. Every type is at v1 at M3, so the table is
 * empty; a later bump adds its entry here (the contract names the table type). A type the catalogue
 * no longer knows reads as `legacy.ignored` (returned as `undefined`, skipped by every reader).
 */
export const UPCASTERS: SessionEventUpcasterTable = {};

export function isSessionEventType(type: string): type is SessionEventType {
  return Object.hasOwn(SESSION_EVENT_PAYLOADS, type);
}

export interface RawPayload {
  type: string;
  v: number;
  payload: Record<string, unknown>;
}

export type Upcast =
  | { kind: 'event'; type: SessionEventType; payload: Record<string, unknown> }
  | { kind: 'tombstone'; type: SessionEventType; payload: Record<string, unknown> }
  | { kind: 'ignored' };

/** A payload scrubbed by `messages.delete` (L06 §5.16.1): kept as stored, never re-validated. */
export function isTombstone(payload: Record<string, unknown>): boolean {
  return payload['tombstone'] === true;
}

/**
 * Brings one stored payload to the current version and validates it. A payload that still fails
 * its schema after upcasting is corrupt data and reads as ignored (never a half-valid event).
 */
export function upcast(raw: RawPayload, table: SessionEventUpcasterTable = UPCASTERS): Upcast {
  if (!isSessionEventType(raw.type)) return { kind: 'ignored' };
  if (isTombstone(raw.payload)) return { kind: 'tombstone', type: raw.type, payload: raw.payload };
  let payload = raw.payload;
  for (let v = raw.v; v < SESSION_EVENT_VERSION; v += 1) {
    const step = table[raw.type]?.[v];
    if (!step) return { kind: 'ignored' };
    payload = step(payload);
  }
  const parsed = SESSION_EVENT_PAYLOADS[raw.type].safeParse(payload);
  if (!parsed.success) return { kind: 'ignored' };
  return { kind: 'event', type: raw.type, payload: parsed.data as Record<string, unknown> };
}

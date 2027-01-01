import type { EventName } from '@koda/contracts/events';
import type { Principal } from '@koda/contracts/principal';
import { parseEventPayload } from '@koda/contracts/events';
import type { ChangeFeed, ChangeEntry, Db, EventStore, JsonValue, WriteTx } from '../../db';
import { KodaError, type Clock, type IdGenerator } from '../../kernel';
import type { CoveredRows } from '../ports';

/** What G's stores share: the database, the feed, stored events, time, ids and row integrity. */
export interface StoreContext {
  db: Db;
  feed: ChangeFeed;
  events: EventStore;
  clock: Clock;
  ids: IdGenerator;
  covered: CoveredRows;
}

/** Appends a catalogued guardrail event inside `tx` (payload validated first). */
export function emit(
  ctx: StoreContext,
  tx: WriteTx,
  name: EventName,
  principal: Principal,
  payload: Record<string, JsonValue>,
  entity: { kind: string; id: string },
): void {
  const parsed = parseEventPayload(name, payload);
  if (!parsed.success) throw new KodaError('core.internal', { detail: `bad ${name} payload` });
  ctx.events.append(tx, {
    name,
    principal,
    payload: parsed.data as Record<string, JsonValue>,
    entityKind: entity.kind,
    entityId: entity.id,
  });
}

export const guardrailsChange = (
  entityId: string | null,
  op: ChangeEntry['op'] = 'upsert',
): ChangeEntry => ({ topic: 'guardrails', entityId, op });

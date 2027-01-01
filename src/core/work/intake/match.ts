import { createHash } from 'node:crypto';
import * as z from 'zod';
import type { StoredEvent, WriteTx } from '../../db';
import { isKodaError } from '../../kernel';
import { matches, parseFilter, type EventStart } from '../automations';
import type { Interests, ResolvedTrigger } from './interest';
import { isCreation } from './observe';
import type { EventIntakeDeps } from './ports';
import type { Cause, VendorWrites } from './writes';

/** Which triggers one event starts (L18 §5.7.3 step 5, §5.6, §5.12, §5.13.3). */

/** A chain of runs that start each other ends here (R55). */
const CHAIN_MAX = 3;

export type Received = StoredEvent<'integration.event_received'>;

const EnvelopeSchema = z.looseObject({
  actor: z.looseObject({ id: z.string() }).nullable(),
  resource: z.looseObject({ id: z.string() }),
  occurredAt: z.iso.datetime(),
  fields: z.record(z.string(), z.unknown()),
  raw: z.unknown().optional(),
});
type StoredEnvelope = z.infer<typeof EnvelopeSchema>;

/** One change of one item, for a hand-over from a host whose own count means nothing here. */
export const handledValue = (
  { source, accountId }: { source: string; accountId: string },
  itemId: string,
  field: string,
  digest: string,
) => [source, accountId, itemId, field, digest].join(':');

export const valueDigest = (value: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(value) ?? 'null')
    .digest('hex');

/** `<kind>:<id>:<field>:desktop:<n>`: the field of a key that only this receiver uses. */
export const scopedField = (key: string): string | null =>
  /:([^:]+):desktop:\d+$/.exec(key)?.[1] ?? null;

export function createMatcher(
  deps: Pick<EventIntakeDeps, 'automations' | 'payloads' | 'logger'> & {
    interests: Interests;
    writes: Pick<VendorWrites, 'causeOf' | 'pending'>;
  },
) {
  const { interests } = deps;

  /** Whether the event can be the echo of a write of a run. */
  const canEcho = ({ payload }: Received) =>
    isCreation(interests.sourceOf(payload.source), payload.name);

  function handledElsewhere(
    tx: WriteTx,
    id: string,
    event: Received,
    envelope: StoredEnvelope,
  ): boolean {
    const { dedupKey, previousObservedAt } = event.payload;
    const field = scopedField(dedupKey);
    if (field === null)
      return (
        tx.conn
          .prepare(
            `select 1 from automation_handled_keys
              where automation_id = ? and form = 'key' and dedup_key = ?`,
          )
          .get(id, dedupKey) !== undefined
      );
    const seen = previousObservedAt === undefined ? 0 : Date.parse(previousObservedAt);
    const key = handledValue(
      event.payload,
      envelope.resource.id,
      field,
      valueDigest(envelope.fields[field]),
    );
    // The next change to the same value is a new one, so the row is used up.
    return (
      tx.conn
        .prepare(
          `delete from automation_handled_keys
            where automation_id = ? and form = 'value' and dedup_key = ? and through >= ?`,
        )
        .run(id, key, seen).changes > 0
    );
  }

  function accepts(
    text: string,
    { fields, raw }: { fields: Readonly<Record<string, unknown>>; raw?: unknown },
  ): boolean {
    try {
      return matches(parseFilter(text, Object.keys(fields)), { payload: raw, fields });
    } catch (error) {
      // A name that this event does not carry matches nothing.
      if (isKodaError(error) && error.code === 'automation.invalid_filter') return false;
      throw error;
    }
  }

  function passes(trigger: ResolvedTrigger, event: Received, envelope: StoredEnvelope): boolean {
    if (!interests.covers(trigger, event.payload.resource)) return false;
    const query = trigger.scope?.query;
    const found = envelope.fields['query'];
    if (query && !(Array.isArray(found) && found.includes(query))) return false;
    return accepts(trigger.filter, envelope);
  }

  /** Starts or skips one automation. The same rule for events of a vendor and of Koda itself. */
  function start(
    tx: WriteTx,
    automationId: string,
    cause: Pick<Cause, 'automationId' | 'chainDepth'> | null,
    event: Omit<EventStart, 'chainDepth'> & { at: number },
  ): void {
    const { at, ...trigger } = event;
    const chainDepth = cause?.chainDepth ?? 0;
    if (cause?.automationId === automationId || chainDepth >= CHAIN_MAX)
      deps.automations.skip(tx, automationId, {
        reason: 'loop',
        ref: trigger.ref,
        from: at,
        to: at,
        count: 1,
        ...(trigger.seq === undefined ? {} : { seq: trigger.seq }),
      });
    else deps.automations.fire(tx, automationId, { ...trigger, chainDepth });
  }

  return {
    start,
    accepts,
    /** True when the answer of a call in flight may still say who caused it. */
    waits: (event: Received) => canEcho(event) && deps.writes.pending(event.payload),
    /**
     * `only`: for one automation that has just come back, when an event of its absence is looked at
     * again (R4344). The host kept what it handled, so the place of then does not decide any more.
     */
    match(tx: WriteTx, event: Received, only?: string): void {
      const seq = only === undefined ? event.seq : undefined;
      const { source, accountId, dedupKey, payloadBlobId, name, causedByRunId } = event.payload;
      const candidates = interests
        .triggers(seq)
        .filter((t) => t.source === source && t.accountId === accountId && t.event === name)
        .filter((t) => only === undefined || t.automationId === only);
      if (candidates.length === 0) return;
      const parsed = EnvelopeSchema.safeParse(deps.payloads.read(payloadBlobId));
      if (!parsed.success) {
        deps.logger.warn('event payload is gone', { source, event: name });
        return;
      }
      const envelope = parsed.data;
      // Looked up again: the echo can be older than the record of the write.
      const cause = canEcho(event)
        ? deps.writes.causeOf(event.payload, {
            id: envelope.resource.id,
            actorId: envelope.actor?.id ?? null,
            occurredAt: Date.parse(envelope.occurredAt),
            ...(causedByRunId === undefined ? {} : { runId: causedByRunId }),
          })
        : null;
      const shared = scopedField(dedupKey) === null;
      for (const { automationId, ...rest } of candidates) {
        if (!passes({ automationId, ...rest }, event, envelope)) continue;
        if (handledElsewhere(tx, automationId, event, envelope)) continue;
        start(tx, automationId, cause, {
          ref: `ie:${source}:${dedupKey}`,
          ...(shared ? { key: `e:${source}:${dedupKey}` } : {}),
          payloadBlob: payloadBlobId,
          at: event.at,
          ...(seq === undefined ? {} : { seq }),
        });
      }
    },
  };
}

export type Matcher = ReturnType<typeof createMatcher>;

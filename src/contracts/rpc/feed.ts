import { eventIterator, oc } from '@orpc/contract';
import * as z from 'zod';
import { isValidTopic } from '../topics';

// ---------------------------------------------------------------------------------------------
// Shared RPC shapes (L00 §4.3, L01 §3.2, §3.4, §5.10). Every module's contract file builds on
// these; they live here because L01 owns them.

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** Optional on every command input (L00 §4.3, L01 §5.10): a ULID minted per user action. */
export const IdempotencyKeySchema = z.string().max(64).regex(ULID);

/** Opaque page cursor of a paged query; clients pass back `nextCursor` unchanged. */
export const CursorSchema = z.string().min(1).max(512);

/** Feed head after a command's commit (L01 §3.2); a client ignores its own feed echo with it. */
export const ChangeSeqSchema = z.number().int().min(0);

/** `CommandResult<T> = { value, changeSeq }` (L00 §4.3, L01 §3.2). */
export function commandResult<T extends z.ZodType>(value: T) {
  return z.object({ value, changeSeq: ChangeSeqSchema });
}

/** `{ ok: true }`, the value of commands that return nothing else. */
export const OkSchema = z.object({ ok: z.literal(true) });
export const OkResultSchema = commandResult(OkSchema);

/** A page of a query that can grow (L00 §4.3): `nextCursor` is null on the last page. */
export function page<T extends z.ZodType>(item: T, maxItems = 500) {
  return z.object({ items: z.array(item).max(maxItems), nextCursor: CursorSchema.nullable() });
}

/** Command input with the optional idempotency key added (strict, like every input). */
export function commandInput<S extends z.core.$ZodLooseShape>(shape: S) {
  return z.strictObject({ ...shape, idempotencyKey: IdempotencyKeySchema.optional() });
}

/**
 * Client-chosen id of one stream subscription (UUID or ULID). It names the stream in
 * `streams.ack` and `streams.cancel`; subscribe inputs accept it as optional `streamId`. A stream
 * subscribed without one can be cancelled only by aborting its iterator.
 */
export const StreamIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

/**
 * Why the server closed a stream (`end` frame, L01 §3.4). `completed`: the watched thing reached
 * its terminal state (`jobs.watch`, L02 §3).
 */
export const StreamEndReasonSchema = z.enum(['entity-deleted', 'shutdown', 'revoked', 'completed']);

const IsoTime = z.iso.datetime();

/**
 * The frame union every stream yields (L01 §3.4). The item, cursor and (optional) snapshot types
 * are the stream owner's; L01 treats them as opaque. `items` holds ≤ 500 items per frame (§5.7).
 */
export function streamFrame<I extends z.ZodType, C extends z.ZodType>(item: I, cursor: C) {
  return z.discriminatedUnion('type', [
    z.object({ type: z.literal('items'), items: z.array(item).max(500), cursor }),
    z.object({ type: z.literal('lagged'), resumeAfter: cursor }),
    z.object({ type: z.literal('resync'), head: cursor }),
    z.object({ type: z.literal('heartbeat'), at: IsoTime }),
    z.object({ type: z.literal('end'), reason: StreamEndReasonSchema }),
  ]);
}

/** `streamFrame` plus the `snapshot` frame, for streams with a full-state form (status, jobs). */
export function snapshotStreamFrame<I extends z.ZodType, C extends z.ZodType, S extends z.ZodType>(
  item: I,
  cursor: C,
  snapshot: S,
) {
  return z.discriminatedUnion('type', [
    ...streamFrame(item, cursor).options,
    z.object({ type: z.literal('snapshot'), value: snapshot, cursor }),
  ]);
}

/** Stream limits of L01 §5.7. */
export const STREAM_LIMITS = {
  maxItemsPerFrame: 500,
  bufferItems: 2_000,
  bufferBytes: 1_048_576,
  ackEveryMs: 250,
  ackEveryFrames: 100,
  heartbeatMs: 15_000,
  deadAfterMs: 45_000,
  maxStreamsPerClient: 256,
  feedCoalesceMs: 50,
} as const;

// ---------------------------------------------------------------------------------------------
// feed.changes (L01 §3.3, §5.8)

export const ChangeOpSchema = z.enum(['upsert', 'delete', 'invalidate']);

/** L01 §3.4 change-feed item, in stored form (`topic` is a collection, §5.8). */
export const ChangeFeedItemSchema = z.object({
  seq: z.number().int().min(1),
  topic: z.string().min(1).max(64),
  entityId: z.string().max(256).nullable(),
  op: ChangeOpSchema,
});

/** A topic in the L01 §5.8 grammar (topics.ts). */
export const TopicSchema = z.string().max(256).refine(isValidTopic, 'invalid topic');

/**
 * Frames of `feed.changes`: `items` with a numeric cursor, `lagged`, `resync { head }` (refetch,
 * then subscribe with `after: head`), `heartbeat` and `end`. The feed has no snapshot form.
 */
export const FeedFrameSchema = streamFrame(ChangeFeedItemSchema, z.number().int().min(0));

/**
 * L01 §3.3 `feed.changes`. `topics` filters by the §5.8 grammar (absent = every topic); `streamId`
 * names the subscription for `streams.ack`/`streams.cancel`.
 */
export const changes = oc
  .input(
    z.strictObject({
      after: z.number().int().min(0),
      topics: z.array(TopicSchema).min(1).max(64).optional(),
      streamId: StreamIdSchema.optional(),
    }),
  )
  .output(eventIterator(FeedFrameSchema));

// ---------------------------------------------------------------------------------------------
// streams.* (L01 §3.3, §5.7)

/**
 * A stream cursor as the owner defines it: the feed's `seq`, an opaque string, or a small object
 * such as L06's `{ sessionId, seq }`.
 */
export const StreamCursorSchema = z.union([
  z.number().int().min(0),
  z.string().min(1).max(512),
  z.record(z.string().max(64), z.union([z.string().max(512), z.number()])),
]);

/** Releases the stream's server resources within 100 ms (L01 §5.7). Allowed while draining. */
export const cancel = oc.input(commandInput({ streamId: StreamIdSchema })).output(OkResultSchema);

/**
 * The last cursor the client applied on that stream (credit rule, L01 §5.7): at most every
 * 250 ms or 100 frames, and on every heartbeat. `rpc.not_found` for an unknown stream.
 */
export const ack = oc
  .input(commandInput({ streamId: StreamIdSchema, cursor: StreamCursorSchema }))
  .output(OkResultSchema);

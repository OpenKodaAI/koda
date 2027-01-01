import * as z from 'zod';

/**
 * The fake model's script (L28 §5.2). Turns are consumed in order, or the first unused turn whose
 * `when` matches is taken. Skeleton landed with the M2 freeze; package D owns it afterwards.
 */

const FakeErrorSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('rate_limit'), retryAfterS: z.number().min(0) }),
  z.strictObject({ kind: z.literal('auth') }),
  z.strictObject({ kind: z.literal('overloaded') }),
  z.strictObject({ kind: z.literal('context_length') }),
  z.strictObject({ kind: z.literal('network') }),
  z.strictObject({ kind: z.literal('timeout') }),
  z.strictObject({ kind: z.literal('billing') }),
]);
export type FakeError = z.infer<typeof FakeErrorSchema>;

/** `delayMs` on an item waits on the injected clock before the item is streamed (M3, §2.6). */
const ItemDelay = z.number().int().min(0).optional();

const StreamItemSchema = z.union([
  z.strictObject({
    text: z.string(),
    chunkSize: z.number().int().min(1).optional(),
    tokensPerSecond: z.number().min(0).optional(),
    delayMs: ItemDelay,
  }),
  z.strictObject({ reasoning: z.string(), delayMs: ItemDelay }),
  z.strictObject({
    toolCall: z.strictObject({
      name: z.string().min(1),
      args: z.unknown(),
      id: z.string().optional(),
    }),
    delayMs: ItemDelay,
  }),
  z.strictObject({ abortAfterChunks: z.number().int().min(0) }),
]);
export type FakeStreamItem = z.infer<typeof StreamItemSchema>;

const UsageNumbersSchema = z.strictObject({
  input: z.number().int().min(0),
  output: z.number().int().min(0),
  cacheRead: z.number().int().min(0).optional(),
  cacheWrite: z.number().int().min(0).optional(),
  reasoning: z.number().int().min(0).optional(),
  costUsd: z.number().min(0).optional(),
});
export type FakeUsage = z.infer<typeof UsageNumbersSchema>;

const UsageSchema = z.union([
  z.strictObject({
    input: z.number().int().min(0),
    output: z.number().int().min(0),
    cacheRead: z.number().int().min(0).optional(),
    cacheWrite: z.number().int().min(0).optional(),
    reasoning: z.number().int().min(0).optional(),
    costUsd: z.number().min(0).optional(),
  }),
  z.literal('omit'),
]);

export const FakeTurnSchema = z.strictObject({
  when: z
    .strictObject({
      lastUserIncludes: z.string().optional(),
      toolResultFor: z.string().optional(),
      /** In-process tests only: a RegExp cannot cross RPC (Q13); scripts use `systemIncludes`. */
      system: z.instanceof(RegExp).optional(),
      systemIncludes: z.string().optional(),
    })
    .optional(),
  delayMs: z.number().int().min(0).optional(),
  error: FakeErrorSchema.optional(),
  stream: z.array(StreamItemSchema).optional(),
  usage: UsageSchema.optional(),
  /**
   * What the provider had reported when the call is cut (`abortAfterChunks` or the caller's abort
   * signal): recorded in `FakeLanguageModel.aborts` so ledger tests can check estimated rows.
   */
  usageOnAbort: UsageNumbersSchema.optional(),
  finish: z.enum(['stop', 'tool-calls', 'length', 'content-filter']).optional(),
});
export type FakeTurn = z.infer<typeof FakeTurnSchema>;

export const FakeScriptSchema = z.strictObject({
  strict: z.boolean().default(true),
  turns: z.array(FakeTurnSchema),
});
export type FakeScript = z.output<typeof FakeScriptSchema>;
export type FakeScriptInput = z.input<typeof FakeScriptSchema>;

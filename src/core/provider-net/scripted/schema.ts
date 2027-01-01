import * as z from 'zod';

/**
 * The JSON form of the fake model's script (L28 §5.2, `test/fake-model/script-loader.ts`) as the
 * Core's scripted player reads it over `test.fakeModel.load` (R125). Same fields, same defaults
 * (`strict` on), `when.system` (a RegExp) refused: a script that crosses RPC is plain JSON (Q13).
 * A test (`schema.test.ts`) keeps this schema and the host fake's loader in agreement on every
 * run fixture. Compiled into test builds only (`__KODA_TEST_HOOKS__`).
 */

function createScriptSchema() {
  const Count = z.number().int().min(0);
  const ItemDelay = Count.optional();

  const ErrorSchema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('rate_limit'), retryAfterS: z.number().min(0) }),
    z.strictObject({ kind: z.literal('auth') }),
    z.strictObject({ kind: z.literal('overloaded') }),
    z.strictObject({ kind: z.literal('context_length') }),
    z.strictObject({ kind: z.literal('network') }),
    z.strictObject({ kind: z.literal('timeout') }),
    z.strictObject({ kind: z.literal('billing') }),
  ]);

  const ItemSchema = z.union([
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
    z.strictObject({ abortAfterChunks: Count }),
  ]);

  const UsageNumbers = z.strictObject({
    input: Count,
    output: Count,
    cacheRead: Count.optional(),
    cacheWrite: Count.optional(),
    reasoning: Count.optional(),
    costUsd: z.number().min(0).optional(),
  });

  const ScriptedTurnSchema = z.strictObject({
    when: z
      .strictObject({
        lastUserIncludes: z.string().optional(),
        toolResultFor: z.string().optional(),
        systemIncludes: z.string().optional(),
      })
      .optional(),
    delayMs: Count.optional(),
    error: ErrorSchema.optional(),
    stream: z.array(ItemSchema).optional(),
    usage: z.union([UsageNumbers, z.literal('omit')]).optional(),
    usageOnAbort: UsageNumbers.optional(),
    finish: z.enum(['stop', 'tool-calls', 'length', 'content-filter']).optional(),
  });

  return z.strictObject({
    strict: z.boolean().default(true),
    turns: z.array(ScriptedTurnSchema).max(1_000),
  });
}

export const ScriptedScriptSchema = /* @__PURE__ */ createScriptSchema();
export type ScriptedScript = z.output<typeof ScriptedScriptSchema>;
export type ScriptedTurn = ScriptedScript['turns'][number];
export type ScriptedUsage = NonNullable<ScriptedTurn['usageOnAbort']>;
export type ScriptedItem = NonNullable<ScriptedTurn['stream']>[number];
export type ScriptedError = NonNullable<ScriptedTurn['error']>;

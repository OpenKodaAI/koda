import * as z from 'zod';
import { FakeScriptSchema, FakeTurnSchema, type FakeScript } from './schema';

/**
 * Scripts that cross RPC (`test.fakeModel.load`, L28 §5.6) are plain JSON: `when.system` (a
 * RegExp) is refused, `when.systemIncludes` is the portable matcher (Q13). Strict mode stays the
 * default, so an unscripted request fails the test (L28 AC 5).
 */
const JsonWhenSchema = z.strictObject({
  lastUserIncludes: z.string().optional(),
  toolResultFor: z.string().optional(),
  systemIncludes: z.string().optional(),
});

const JsonTurnSchema = FakeTurnSchema.extend({ when: JsonWhenSchema.optional() });

export const FakeScriptJsonSchema = z.strictObject({
  strict: z.boolean().default(true),
  turns: z.array(JsonTurnSchema).max(1_000),
});

/** Parses a JSON script (an object or its text) into the in-process script shape. */
export function loadFakeScript(input: unknown): FakeScript {
  const value = typeof input === 'string' ? (JSON.parse(input) as unknown) : input;
  return FakeScriptSchema.parse(FakeScriptJsonSchema.parse(value));
}

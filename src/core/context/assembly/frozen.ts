import * as z from 'zod';
import { ContextCategoryIdSchema, DeferredContextSchema } from '@koda/contracts/entities/context';

/**
 * The frozen turn context of a run (L07 §5.1.1), stored as the `turn.context` blob at the run's
 * first model call. It holds sections 1–9 (tools and system text), section 11 (session preamble)
 * and section 13 (the turn context proper), so every later call of the run sends the same bytes
 * (AC 1) and an instruction edit mid-run changes nothing until the next run (AC 2). Later runs
 * replay only `turn` inside this run's triggering message. The blob is a file: it is parsed with
 * Zod on every read (AGENTS rule 5).
 */

export const FROZEN_VERSION = 1;

const Text = z.string().max(4_000_000);

export const FrozenToolSchema = z.object({
  name: z.string().min(1).max(128),
  description: z.string().max(4_096),
  inputSchema: z.record(z.string(), z.unknown()),
  category: z.enum(['tools', 'integrations']),
  /** `items` entry: the tool's group, or the integration/server for `integrations`. */
  item: z.string().max(200),
});

export const FrozenSystemSchema = z.object({
  /** L07 §5.1 section number (3–9). */
  section: z.number().int().min(3).max(9),
  category: ContextCategoryIdSchema,
  item: z.string().max(200),
  text: Text,
});

export const FrozenDocSchema = z.object({
  v: z.literal(FROZEN_VERSION),
  promptVersion: z.string().max(32),
  tools: z.array(FrozenToolSchema).max(512),
  system: z.array(FrozenSystemSchema).max(16),
  /** Section 11, null when the session has no preamble. */
  preamble: Text.nullable(),
  pins: Text.optional(),
  recallTokens: z.int().nonnegative().optional(),
  knowledgeTokens: z.int().nonnegative().optional(),
  dropped: z.object({ count: z.int().nonnegative(), tokens: z.int().nonnegative() }).optional(),
  /** Section 13: appended to the triggering user message. */
  turn: Text,
  deferred: z.array(DeferredContextSchema).max(3),
});

export type FrozenTool = z.infer<typeof FrozenToolSchema>;
export type FrozenSystem = z.infer<typeof FrozenSystemSchema>;
export type FrozenDoc = z.infer<typeof FrozenDocSchema>;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

/** Canonical bytes: `JSON.stringify` of the parsed shape, key order as built. */
export function encodeFrozen(doc: FrozenDoc): Uint8Array {
  return encoder.encode(JSON.stringify(doc));
}

/** `undefined` when the bytes are not a frozen document of this version. */
export function decodeFrozen(bytes: Uint8Array): FrozenDoc | undefined {
  try {
    const parsed = FrozenDocSchema.safeParse(JSON.parse(decoder.decode(bytes)));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

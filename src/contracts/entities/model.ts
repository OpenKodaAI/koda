import * as z from 'zod';
import { EFFORT_LEVELS, EffortLevelSchema, type EffortLevel } from './common';

/**
 * Models (L04 §2.3, §2.6, §5.6, §5.8, §9.1 item 7). `ModelProfile` is stored in
 * `models.profile_json` and validated with this schema on every read and write; it is also what
 * `providers.profile` returns. Capability fields default to their "absent" value when no source
 * states them (§2.6).
 */

export { EFFORT_LEVELS, EffortLevelSchema, type EffortLevel };

/** L04 §2.3 model id `<prv_id>:<slug>` (split at the **first** colon; slugs may hold `:` and `/`). */
export const ModelIdSchema = z
  .string()
  .max(256)
  .regex(/^prv_[0-9A-HJKMNP-TV-Z]{26}:.+$/, 'expected <prv_id>:<slug>');
export type ModelId = z.infer<typeof ModelIdSchema>;

/** Splits a model id at the first colon (L04 §2.3). `undefined` when it is not one. */
export function splitModelId(id: string): { connectionId: string; slug: string } | undefined {
  const at = id.indexOf(':');
  if (at <= 0 || at === id.length - 1) return undefined;
  return { connectionId: id.slice(0, at), slug: id.slice(at + 1) };
}

/** Provider API identifier (`models.slug`). */
export const ModelSlugSchema = z.string().min(1).max(200);
/** `<models.dev provider>/<model id>` (L04 §2.3 `catalogue_key`). */
export const CatalogueKeySchema = z
  .string()
  .min(3)
  .max(256)
  .regex(/^[a-z0-9][a-z0-9._-]*\/.+$/, 'expected <provider>/<model>');

export const MODEL_KINDS = ['chat', 'embedding', 'transcription', 'speech'] as const;
export const ModelKindSchema = z.enum(MODEL_KINDS);
export type ModelKind = z.infer<typeof ModelKindSchema>;

export const MODEL_TIERS = ['flagship', 'balanced', 'fast', 'local'] as const;
export const ModelTierSchema = z.enum(MODEL_TIERS);
export type ModelTier = z.infer<typeof ModelTierSchema>;

/** L04 §2.3 `profile_source`. */
export const PROFILE_SOURCES = [
  'catalogue',
  'runtime',
  'local-server',
  'inferred',
  'override',
] as const;
export const ProfileSourceSchema = z.enum(PROFILE_SOURCES);
export type ProfileSource = z.infer<typeof ProfileSourceSchema>;

/** L04 §2.6 `runtime`: who executes a call to the model (L05). */
export const MODEL_RUNTIMES = ['native', 'claude-cli', 'codex', 'copilot', 'acp'] as const;
export const ModelRuntimeSchema = z.enum(MODEL_RUNTIMES);
export type ModelRuntime = z.infer<typeof ModelRuntimeSchema>;

/** Where a merged profile field came from (L04 §5.3 merge order), shown in the Models drawer. */
export const FIELD_SOURCES = [
  'bundled',
  'remote',
  'koda-overrides',
  'runtime',
  'local-server',
  'user',
  'inferred',
] as const;
export const FieldSourceSchema = z.enum(FIELD_SOURCES);
export type FieldSource = z.infer<typeof FieldSourceSchema>;

/** Keys that would reach `Object.prototype` when a path is walked on a plain object. */
export const UNSAFE_PATH_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

/**
 * The dotted `providerOptions` path of a native effort (L04 §5.6): one to five identifiers, never
 * a key that walks the prototype (L04 §7: overrides and restored rows are untrusted input).
 */
const Param = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9]*){0,4}$/)
  .refine((param) => param.split('.').every((key) => !UNSAFE_PATH_KEYS.has(key)), 'unsafe key');
const Tokens = z.number().int().min(0).max(1_000_000);

/** L04 §2.6 `NativeEffort`: the exact native parameter one level maps to (§5.6). */
export const NativeEffortSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('effort'), param: Param, value: z.string().min(1).max(32) }),
  z.strictObject({ kind: z.literal('budget'), param: Param, tokens: Tokens }),
  z.strictObject({ kind: z.literal('level'), param: Param, value: z.string().min(1).max(32) }),
  z.strictObject({ kind: z.literal('toggle'), param: Param, on: z.boolean() }),
  z.strictObject({ kind: z.literal('cli'), value: z.string().min(1).max(32) }),
]);
export type NativeEffort = z.infer<typeof NativeEffortSchema>;

/** Bounds of L04 §7: context ≤ 100M tokens. */
const ContextTokens = z.number().int().min(0).max(100_000_000);
const PlainText = z.string().max(2_000);

/** Strictly ascending on the ladder (no repeats). */
const ascending = (levels: readonly EffortLevel[]) =>
  levels.every((level, i) => {
    const prev = levels[i - 1];
    return prev === undefined || EFFORT_LEVELS.indexOf(prev) < EFFORT_LEVELS.indexOf(level);
  });

/** L04 §2.6 `ModelProfile`, every field, without the cross-field rules (extend this one). */
export const ModelProfileObjectSchema = z.strictObject({
  slug: ModelSlugSchema,
  name: z.string().min(1).max(200),
  family: z.string().min(1).max(64),
  description: PlainText.optional(),
  kind: ModelKindSchema,
  tier: ModelTierSchema,
  input: z.array(z.enum(['text', 'image', 'audio', 'video', 'pdf'])).max(5),
  output: z.array(z.enum(['text', 'image', 'audio'])).max(3),
  pdfLimits: z
    .strictObject({
      maxPages: z.number().int().min(1).max(100_000),
      maxBytes: z.number().int().min(1),
    })
    .optional(),
  embedding: z
    .strictObject({
      dimensions: z.number().int().min(1).max(65_536),
      queryPrefix: z.string().max(200).optional(),
      documentPrefix: z.string().max(200).optional(),
      recallFloor: z.number().min(-1).max(1),
      vectorOnlyFloor: z.number().min(-1).max(1),
    })
    .optional(),
  tools: z.boolean(),
  structuredOutput: z.boolean(),
  code: z.boolean(),
  contextWindow: ContextTokens,
  maxOutput: ContextTokens,
  maxInput: ContextTokens.optional(),
  promptCaching: z.enum(['none', 'automatic', 'explicit']),
  cacheTtls: z.array(z.enum(['5m', '1h'])).max(2),
  nativeCompaction: z.enum(['anthropic', 'openai']).nullable(),
  contextEditing: z.boolean(),
  nativeToolSearch: z.boolean(),
  tokenCountEndpoint: z.boolean(),
  webSearch: z.boolean(),
  computerUse: z.enum(['anthropic', 'openai', 'google']).nullable(),
  computerUseTool: z.string().min(1).max(64).optional(),
  computerUseScreenshot: z
    .strictObject({
      maxW: z.number().int().min(1).max(16_384),
      maxH: z.number().int().min(1).max(16_384),
      maxPixels: z.number().int().min(1),
    })
    .optional(),
  efforts: z
    .array(EffortLevelSchema)
    .max(EFFORT_LEVELS.length)
    .refine(ascending, 'efforts must be ascending'),
  defaultEffort: EffortLevelSchema.nullable(),
  effortMap: z.partialRecord(EffortLevelSchema, NativeEffortSchema),
  runtime: ModelRuntimeSchema,
  knowledgeCutoff: z.string().max(32).optional(),
  releasedAt: z.string().max(32).optional(),
  deprecated: z.boolean(),
  openWeights: z.boolean(),
});

/** The cross-field rules of §2.6: `defaultEffort` is null iff `efforts` is empty, else one of them. */
export function isEffortConsistent(p: {
  efforts: readonly EffortLevel[];
  defaultEffort: EffortLevel | null;
}): boolean {
  if (p.efforts.length === 0) return p.defaultEffort === null;
  return p.defaultEffort !== null && p.efforts.includes(p.defaultEffort);
}

/** L04 §2.6 `ModelProfile` with its rules: what `models.profile_json` must parse as. */
export const ModelProfileSchema = ModelProfileObjectSchema.refine(isEffortConsistent, {
  message: 'defaultEffort must be null iff efforts is empty, else one of efforts',
});
export type ModelProfile = z.infer<typeof ModelProfileSchema>;

/** The profile field names, for per-field sources (L04 §5.3) and override patches. */
export const MODEL_PROFILE_FIELDS = Object.keys(
  ModelProfileObjectSchema.shape,
) as readonly (keyof ModelProfile)[];

/** L04 §5.8 roles. `fast` and `title` are one-shot roles. */
export const ROLES = ['chat', 'coding', 'fast', 'title'] as const;
export const RoleSchema = z.enum(ROLES);
export type Role = z.infer<typeof RoleSchema>;

/**
 * L04 §5.8 `ModelDefaults`, with the M2 nullability of breakdown §6 Q2: `chat` and `coding` are
 * null until a connection is first connected. Stored in `model_defaults` (L04 §2.9).
 */
export const ModelDefaultsSchema = z.strictObject({
  chat: ModelIdSchema.nullable(),
  coding: ModelIdSchema.nullable(),
  fast: ModelIdSchema.nullable(),
  title: ModelIdSchema.nullable(),
  fallback: z.strictObject({
    modelId: ModelIdSchema.nullable(),
    enabled: z.boolean(),
    allowCrossing: z.boolean(),
  }),
  effort: EffortLevelSchema,
});
export type ModelDefaults = z.infer<typeof ModelDefaultsSchema>;

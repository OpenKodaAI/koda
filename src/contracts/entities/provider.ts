import * as z from 'zod';
import { PROVIDER_BRANDS, TEST_PROVIDER_BRAND } from '../providers/brands';
import { idSchema } from '../schemas/ids';
import { EFFORT_LEVELS, EffortLevelSchema } from './common';
import {
  ModelIdSchema,
  ModelKindSchema,
  ModelRuntimeSchema,
  ModelSlugSchema,
  ModelTierSchema,
  ProfileSourceSchema,
} from './model';

/**
 * Provider connections, credentials and their views (L04 §2.1, §2.2, §2.7, §3, §4, §9, §9.1). The
 * view schemas are what `providers.*` returns; `views/platform.ts` holds the same shapes as plain
 * types for the renderer (`provider.test.ts` keeps them equal).
 */

const IsoTime = z.iso.datetime();

export const ConnectionIdSchema = idSchema('prv');
export const CredentialIdSchema = idSchema('crd');

/** L04 §9.1 item 1 brands. The desktop build's schema rejects the test brand `fake` (L04 §2.1). */
export const ProviderBrandSchema = z.enum(PROVIDER_BRANDS);
export type ProviderBrand = z.infer<typeof ProviderBrandSchema>;

/**
 * The brand schema of a test build (`KODA_TEST_HOOKS`, L28 §5.2): the Core picks it at compose time.
 * The production bundle check (L28 AC 12) asserts no `fake` row and no `FakeLanguageModel`.
 */
export const TestProviderBrandSchema = ProviderBrandSchema.or(z.literal(TEST_PROVIDER_BRAND));
export type TestProviderBrand = z.infer<typeof TestProviderBrandSchema>;

/** `providers.addConnection` `kind` (L04 §3). `catalog` = another connection of a catalogue brand. */
export const CONNECTION_KINDS = ['catalog', 'custom', 'local', 'acp'] as const;
export const ConnectionKindSchema = z.enum(CONNECTION_KINDS);
export type ConnectionKind = z.infer<typeof ConnectionKindSchema>;

/** L04 §2.2 `kind`. `none` identifies a keyless custom endpoint. `cli` uses a runtime login. */
export const CREDENTIAL_KINDS = ['api-key', 'cli', 'local', 'none'] as const;
export const CredentialKindSchema = z.enum(CREDENTIAL_KINDS);
export type CredentialKind = z.infer<typeof CredentialKindSchema>;

/** L04 §4.1. */
export const CREDENTIAL_STATUSES = ['untested', 'ok', 'error', 'signed-out'] as const;
export const CredentialStatusSchema = z.enum(CREDENTIAL_STATUSES);
export type CredentialStatus = z.infer<typeof CredentialStatusSchema>;

/** L04 §4.2 (derived). */
export const CONNECTION_STATUSES = ['connected', 'disconnected', 'error'] as const;
export const ConnectionStatusSchema = z.enum(CONNECTION_STATUSES);
export type ConnectionStatus = z.infer<typeof ConnectionStatusSchema>;

/** L04 §5.11 / §9.1 item 4. */
export const USAGE_STATES = ['reported', 'unknown', 'stale', 'not-applicable'] as const;
export const UsageStateSchema = z.enum(USAGE_STATES);
export type UsageState = z.infer<typeof UsageStateSchema>;

/** L04 §2.7 `window_key` and `source`. */
export const USAGE_WINDOW_KEYS = ['5h', 'week', 'opus-week', 'month', 'credits'] as const;
export const UsageWindowKeySchema = z.enum(USAGE_WINDOW_KEYS);
export const USAGE_WINDOW_SOURCES = ['cli-event', 'cli-request', 'provider-api', 'none'] as const;
export const UsageWindowSourceSchema = z.enum(USAGE_WINDOW_SOURCES);

/** L04 §2.2 `runtime` of a `cli` credential (L05). */
export const CliRuntimeSchema = z.enum(['claude-cli', 'codex', 'copilot', 'acp']);

/** L04 §5.12 limits. */
export const PROVIDER_LIMITS = {
  connections: 64,
  credentialsPerConnection: 8,
  listedModelsPerConnection: 2_000,
  enabledModelsPerConnection: 200,
  maxInFlight: { min: 1, max: 32, default: 4 },
  maxConcurrentRuns: { min: 1, max: 16, default: 4, cliDefault: 2 },
  planMonthlyUsdMax: 10_000,
  nameMax: 80,
  labelMax: 80,
  baseUrlMax: 2_048,
} as const;

export const ConnectionNameSchema = z.string().trim().min(1).max(PROVIDER_LIMITS.nameMax);
export const CredentialLabelSchema = z.string().trim().min(1).max(PROVIDER_LIMITS.labelMax);
/** Parsed as a URL here; scheme, `http` and address rules are the Core's (L04 §7, `provider.*_url`). */
export const BaseUrlSchema = z.string().min(1).max(PROVIDER_LIMITS.baseUrlMax);

/**
 * L04 §3 `updateCredential.plan` (§2.8, §5.11): `monthlyUsd` is a price the user typed or
 * confirmed, 0–10,000, or null for unknown. Out of range → `provider.plan_invalid` (the Core checks
 * so the code, not `rpc.invalid_input`, reaches the field).
 */
export const PlanInputSchema = z.strictObject({
  key: z.string().min(1).max(64).optional(),
  name: z.string().trim().min(1).max(80).optional(),
  monthlyUsd: z.number().nullable().optional(),
});
export type PlanInput = z.infer<typeof PlanInputSchema>;

/**
 * Register an ACP executable for review (L04 §3, L05 §2). Registration alone never grants trust.
 */
export const AcpAgentInputSchema = z.strictObject({
  command: z.string().min(1).max(4_096),
  args: z.array(z.string().max(4_096)).max(64).optional(),
  displayName: z.string().trim().min(1).max(80).optional(),
});
export type AcpAgentInput = z.infer<typeof AcpAgentInputSchema>;

// ---------------------------------------------------------------------------------------------
// Views (L04 §9, §9.1)

/** L04 §9.1 item 4 `plan`. */
export const PlanViewSchema = z.strictObject({
  name: z.string().max(80),
  monthlyUsd: z.number().min(0).max(PROVIDER_LIMITS.planMonthlyUsdMax).nullable(),
  nameSource: z.enum(['runtime', 'user']),
});

/**
 * L04 §9.1 item 4 credential row, plus `lastError` (breakdown §6 Q17: a locked vault or an orphaned
 * secret shows as `status: 'error'` with `vault.locked` / `secret.not_found`, derived in the view).
 */
export const CredentialViewSchema = z.strictObject({
  id: CredentialIdSchema,
  connectionId: ConnectionIdSchema,
  kind: CredentialKindSchema,
  label: z.string().max(80),
  masked: z.string().max(64).optional(),
  status: CredentialStatusSchema,
  lastError: z.string().max(128).optional(),
  lastTestedAt: IsoTime.optional(),
  latencyMs: z.number().int().min(0).optional(),
  isDefault: z.boolean(),
  rotateOnLimit: z.boolean(),
  plan: PlanViewSchema.optional(),
});
export type CredentialView = z.infer<typeof CredentialViewSchema>;

/** L04 §9.1 item 5. */
export const UsageWindowViewSchema = z.strictObject({
  id: z.string().min(1).max(64),
  label: z.string().max(80),
  used: z.number().min(0).max(1).nullable(),
  resetsInSeconds: z.number().int().min(0).nullable(),
  observedAt: IsoTime.optional(),
  stale: z.boolean(),
});
export type UsageWindowView = z.infer<typeof UsageWindowViewSchema>;

export const MODEL_CAPABILITIES = [
  'vision',
  'tools',
  'reasoning',
  'audio',
  'code',
  'fast',
] as const;

/** L04 §9 `Model` view with §9.1 item 3. Prices in USD per MTok; `null` = unknown, 0 for local. */
export const ModelViewSchema = z.strictObject({
  id: ModelIdSchema,
  providerId: ConnectionIdSchema,
  name: z.string().max(200),
  slug: ModelSlugSchema,
  contextWindow: z.number().int().min(0),
  inputPricePerMTok: z.number().min(0).nullable(),
  outputPricePerMTok: z.number().min(0).nullable(),
  capabilities: z.array(z.enum(MODEL_CAPABILITIES)).max(MODEL_CAPABILITIES.length),
  enabled: z.boolean(),
  tier: ModelTierSchema,
  description: z.string().max(2_000).optional(),
  efforts: z.array(EffortLevelSchema).max(EFFORT_LEVELS.length),
  available: z.boolean(),
  profileSource: ProfileSourceSchema,
  runtime: ModelRuntimeSchema.optional(),
  kind: ModelKindSchema,
  /** The profile's `deprecated` (L04 §2.6): the Models list marks it; a first connect skips it. */
  deprecated: z.boolean(),
});
export type ModelView = z.infer<typeof ModelViewSchema>;

/**
 * L04 §9 `Provider` view with §9.1 item 4. `enabled`, `removable` and `maxInFlight` are added at
 * the M2 freeze (L04 §9.1 item 4, R99): the Providers page needs them to hide Remove on seeded rows
 * and to edit the connection's limits.
 */
export const ProviderViewSchema = z.strictObject({
  id: ConnectionIdSchema,
  brand: ProviderBrandSchema,
  name: z.string().max(80),
  description: z.string().max(400),
  status: ConnectionStatusSchema,
  auth: z.enum(['api-key', 'subscription', 'local']),
  maskedKey: z.string().max(64).optional(),
  baseUrl: z.string().max(PROVIDER_LIMITS.baseUrlMax).optional(),
  plan: PlanViewSchema.optional(),
  usage: z.array(UsageWindowViewSchema).max(16),
  models: z.array(ModelViewSchema).max(PROVIDER_LIMITS.listedModelsPerConnection),
  credentials: z.array(CredentialViewSchema).max(PROVIDER_LIMITS.credentialsPerConnection),
  usageState: UsageStateSchema,
  enabled: z.boolean(),
  removable: z.boolean(),
  maxInFlight: z.number().int().min(1).max(32),
  maxConcurrentRuns: z.number().int().min(1).max(16),
});
export type ProviderView = z.infer<typeof ProviderViewSchema>;

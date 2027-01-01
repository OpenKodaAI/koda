import { eventIterator, oc } from '@orpc/contract';
import * as z from 'zod';
import { SubscriptionOptionSchema } from '../entities/runtime-access';
import { AgentIdSchema } from '../entities/agent';
import { EffortLevelSchema } from '../entities/common';
import {
  CatalogueKeySchema,
  FieldSourceSchema,
  ModelDefaultsSchema,
  ModelIdSchema,
  ModelKindSchema,
  ModelProfileObjectSchema,
  ModelProfileSchema,
  ModelSlugSchema,
  RoleSchema,
} from '../entities/model';
import { PriceRuleRefSchema, PriceRuleSchema, PriceRuleSourceSchema } from '../entities/price';
import {
  AcpAgentInputSchema,
  BaseUrlSchema,
  ConnectionIdSchema,
  ConnectionKindSchema,
  ConnectionNameSchema,
  CredentialIdSchema,
  CredentialKindSchema,
  CredentialLabelSchema,
  CredentialViewSchema,
  ModelViewSchema,
  PlanInputSchema,
  PROVIDER_LIMITS,
  ProviderBrandSchema,
  ProviderViewSchema,
  UsageWindowViewSchema,
} from '../entities/provider';
import { JobIdSchema } from '../entities/storage';
import { SecureFormIdSchema } from '../entities/vault';
import { KodaErrorSchema } from '../schemas/error';
import { StreamIdSchema, commandInput, commandResult, snapshotStreamFrame } from './common';

/**
 * `providers.*` (L04 §3), including subscription detection (L05, M6). Every command publishes `providers`. No input carries a
 * secret value: keys travel through the Secure Form (`secretFormId`, L03) and come back `masked`.
 * Error codes in the comments are L04 §6's; every procedure may also fail with the L01 transport
 * codes (`rpc.invalid_input`, `rpc.forbidden`, …).
 */

const NoInput = z.strictObject({});
/** A Secure Form handle (L03 §3): the key goes from the form to the vault, never through here. */
const SecretFormIdSchema = SecureFormIdSchema;
const ModelList = z.array(ModelViewSchema).max(PROVIDER_LIMITS.listedModelsPerConnection * 4);
const Count = z.number().int().min(0);

// ---------------------------------------------------------------------------------------------
// Queries

/** `providers.list`: every connection, seeded brand rows included — errors: none. */
export const list = oc
  .input(NoInput)
  .output(z.array(ProviderViewSchema).max(PROVIDER_LIMITS.connections + 16));

/** `providers.models` (`kind` default `chat`) — errors: none. */
export const ModelsInputSchema = z.strictObject({
  connectionId: ConnectionIdSchema.optional(),
  enabledOnly: z.boolean().optional(),
  kind: ModelKindSchema.default('chat'),
});
export const models = oc.input(ModelsInputSchema).output(ModelList);

/** `providers.catalogue`: the models a brand would list if connected — errors: none. */
export const catalogue = oc.input(z.strictObject({ brand: ProviderBrandSchema })).output(ModelList);

/**
 * `providers.profile`: the merged profile, its price rule now, and the winning source per field
 * (L04 §5.3, the Models drawer) — errors: `provider.model_not_found`.
 */
export const ProfileResultSchema = ModelProfileObjectSchema.extend({
  /** What an override of this model names; null when the catalogue does not know the model. */
  catalogueKey: CatalogueKeySchema.nullable(),
  price: PriceRuleSchema.nullable(),
  /** `user` when the person entered the price; null when no price is known. */
  priceSource: PriceRuleSourceSchema.nullable(),
  sources: z.partialRecord(z.enum(Object.keys(ModelProfileObjectSchema.shape)), FieldSourceSchema),
});
export const profile = oc
  .input(z.strictObject({ modelId: ModelIdSchema }))
  .output(ProfileResultSchema);

/** `providers.resolveEffort` (L04 §5.6): `effective` null when the model has no control — errors: none. */
export const resolveEffort = oc
  .input(z.strictObject({ modelId: ModelIdSchema, effort: EffortLevelSchema }))
  .output(z.strictObject({ effective: EffortLevelSchema.nullable(), adjusted: z.boolean() }));

/** `providers.defaults` (L04 §5.8) — errors: none. */
export const defaults = oc.input(NoInput).output(ModelDefaultsSchema);

/** `providers.modelUsage`: who names this model — errors: `provider.model_not_found`. */
export const ModelUsageSchema = z.strictObject({
  agents: z
    .array(
      z.strictObject({
        id: AgentIdSchema,
        name: z.string().max(200),
        as: z.enum(['primary', 'fallback']),
      }),
    )
    .max(1_000),
  defaults: z.array(RoleSchema).max(4),
});
export const modelUsage = oc
  .input(z.strictObject({ modelId: ModelIdSchema }))
  .output(ModelUsageSchema);

// ---------------------------------------------------------------------------------------------
// Commands: connections and credentials (local-only, L04 §3)

const ProviderResult = commandResult(ProviderViewSchema);
const CredentialResult = commandResult(CredentialViewSchema);
const DefaultsResult = commandResult(ModelDefaultsSchema);
/** `removeConnection` / `removeCredential` (breakdown §6 Q11): agents whose pin was cleared. */
const RemovedResult = commandResult(
  z.strictObject({ ok: z.literal(true), unpinnedAgents: z.array(AgentIdSchema).max(1_000) }),
);

/**
 * `providers.addConnection` requires an executable definition for ACP. A reviewed definition
 * has a separate trust decision. Other connection kinds use the provider URL rules (L04 §3).
 */
export const AddConnectionInputSchema = commandInput({
  kind: ConnectionKindSchema,
  brand: ProviderBrandSchema.optional(),
  name: ConnectionNameSchema,
  baseUrl: BaseUrlSchema.optional(),
  acp: AcpAgentInputSchema.optional(),
});
export const addConnection = oc.input(AddConnectionInputSchema).output(ProviderResult);

/**
 * `providers.updateConnection`; `baseUrl: null` goes back to the brand's default,
 * `maxConcurrentRuns: null` to the kind's default — errors: `provider.not_found`,
 * `provider.invalid_url`, `provider.insecure_url`, `provider.name_taken`,
 * `provider.key_origin_changed` (the base URL moves to another origin while an `api-key`
 * credential is stored, L04 §7). Any move of the effective base URL makes the connection's
 * tested credentials `untested` (L04 §4.1).
 */
export const UpdateConnectionInputSchema = commandInput({
  id: ConnectionIdSchema,
  name: ConnectionNameSchema.optional(),
  baseUrl: BaseUrlSchema.nullable().optional(),
  enabled: z.boolean().optional(),
  maxInFlight: z.number().int().min(1).max(32).optional(),
  maxConcurrentRuns: z.number().int().min(1).max(16).nullable().optional(),
});
export const updateConnection = oc.input(UpdateConnectionInputSchema).output(ProviderResult);

/**
 * `providers.removeConnection`. Without `force`, pinned agents fail it with `provider.in_use`
 * (params list them); with `force` their pins are cleared and their model shows `missing` (L04
 * §5.8) — errors: `provider.not_found`, `provider.not_removable`, `provider.in_use`.
 */
export const removeConnection = oc
  .input(commandInput({ id: ConnectionIdSchema, force: z.boolean().optional() }))
  .output(RemovedResult);

/**
 * `providers.addCredential`. `secretFormId` is required for `api-key` — errors:
 * `provider.not_found`, `provider.label_taken`, `provider.limit_reached`,
 * `provider.subscription_unsupported`, `secret.not_found`. A CLI login uses an isolated runtime
 * account and rejects an attached API key form.
 */
export const AddCredentialInputSchema = commandInput({
  connectionId: ConnectionIdSchema,
  kind: CredentialKindSchema,
  label: CredentialLabelSchema,
  secretFormId: SecretFormIdSchema.optional(),
});
export const addCredential = oc.input(AddCredentialInputSchema).output(CredentialResult);

/** `providers.updateCredential` — errors: `provider.not_found`, `provider.label_taken`, `provider.plan_invalid`. */
export const UpdateCredentialInputSchema = commandInput({
  id: CredentialIdSchema,
  label: CredentialLabelSchema.optional(),
  rotateOnLimit: z.boolean().optional(),
  plan: PlanInputSchema.optional(),
});
export const updateCredential = oc.input(UpdateCredentialInputSchema).output(CredentialResult);

/** `providers.setDefaultCredential` — errors: `provider.not_found`. */
export const setDefaultCredential = oc
  .input(commandInput({ connectionId: ConnectionIdSchema, credentialId: CredentialIdSchema }))
  .output(ProviderResult);

/** `providers.removeCredential` (L04 §5.2) — errors: `provider.not_found`, `provider.in_use`. */
export const removeCredential = oc
  .input(commandInput({ id: CredentialIdSchema, force: z.boolean().optional() }))
  .output(RemovedResult);

// ---------------------------------------------------------------------------------------------
// Commands: test, sync, discovery, pull, usage

/** `providers.test` input: a stored credential, or a draft from onboarding / the add form. */
export const TestInputSchema = z.union([
  commandInput({ credentialId: CredentialIdSchema }),
  commandInput({
    draft: z.strictObject({
      brand: ProviderBrandSchema,
      kind: CredentialKindSchema,
      baseUrl: BaseUrlSchema.optional(),
      secretFormId: SecretFormIdSchema.optional(),
    }),
  }),
]);
/** `providers.test` (L04 §5.5): never throws a provider error; it is inside the result. */
export const TestResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), latencyMs: Count, models: Count }),
  z.strictObject({ ok: z.literal(false), error: KodaErrorSchema }),
]);
export const test = oc.input(TestInputSchema).output(commandResult(TestResultSchema));

/** `providers.syncModels` (L04 §5.4) — errors: `provider.not_found`, `provider.*` of §6. */
export const syncModels = oc
  .input(commandInput({ connectionId: ConnectionIdSchema }))
  .output(commandResult(z.strictObject({ added: Count, removed: Count, updated: Count })));

/** `providers.setModelEnabled` — errors: `provider.model_not_found`, `provider.limit_reached`. */
export const setModelEnabled = oc
  .input(commandInput({ modelId: ModelIdSchema, enabled: z.boolean() }))
  .output(commandResult(ModelViewSchema));

/** `providers.discoverLocal` (L04 §5.7): the fixed loopback probes — errors: none. */
export const DiscoverResultSchema = z.strictObject({
  found: z
    .array(z.strictObject({ brand: ProviderBrandSchema, baseUrl: BaseUrlSchema, models: Count }))
    .max(8),
});
export const discoverLocal = oc.input(commandInput({})).output(commandResult(DiscoverResultSchema));

/** `providers.pullModel` (Ollama) — errors: `provider.not_found`, `provider.not_local`. */
export const pullModel = oc
  .input(commandInput({ connectionId: ConnectionIdSchema, slug: ModelSlugSchema }))
  .output(commandResult(z.strictObject({ jobId: JobIdSchema })));

/** One `providers.pullProgress` snapshot; `totalBytes` null until the server reports it. */
export const PullProgressSchema = z.strictObject({
  status: z.enum(['queued', 'running', 'done', 'failed', 'cancelled']),
  completedBytes: Count,
  totalBytes: Count.nullable(),
  error: KodaErrorSchema.optional(),
});
/** Frames: `snapshot` per change (cursor = revision), then `end` with `completed`. */
export const PullFrameSchema = snapshotStreamFrame(
  PullProgressSchema,
  z.number().int().min(0),
  PullProgressSchema,
);
/** `providers.pullProgress` — errors: `rpc.not_found`, `provider.pull_failed`. */
export const pullProgress = oc
  .input(z.strictObject({ jobId: JobIdSchema, streamId: StreamIdSchema.optional() }))
  .output(eventIterator(PullFrameSchema));

/**
 * `providers.cancelPull` (L04 §5.7 "cancellable"): cancels a queued or running pull; its progress
 * stream ends with `cancelled` — errors: `rpc.not_found` (not a live pull).
 */
export const cancelPull = oc
  .input(commandInput({ jobId: JobIdSchema }))
  .output(commandResult(z.strictObject({ ok: z.literal(true) })));

/** `providers.refreshUsage` (M2 source: OpenRouter `credits` only) — errors: `provider.not_found`. */
export const refreshUsage = oc
  .input(commandInput({ connectionId: ConnectionIdSchema }))
  .output(commandResult(z.array(UsageWindowViewSchema).max(16)));

// ---------------------------------------------------------------------------------------------
// Commands: model policy (L04 §5.8, §5.9)

/**
 * `providers.setDefault`. Only `fast` and `title` may be cleared with null (L04 §3 event row:
 * `toModelId` null when one was cleared) — errors: `model.unavailable`, `rpc.forbidden`.
 */
export const SetDefaultInputSchema = commandInput({
  role: RoleSchema,
  modelId: ModelIdSchema.nullable(),
}).refine((i) => i.modelId !== null || i.role === 'fast' || i.role === 'title', {
  message: 'only fast and title can be cleared',
  path: ['modelId'],
});
export type SetDefaultInput = z.infer<typeof SetDefaultInputSchema>;
export const setDefault = oc.input(SetDefaultInputSchema).output(DefaultsResult);

/** `providers.setFallback` (local-only: `allowCrossing` is a consent) — errors: `model.unavailable`. */
export const setFallback = oc
  .input(
    commandInput({
      modelId: ModelIdSchema.nullable(),
      enabled: z.boolean(),
      allowCrossing: z.boolean().optional(),
    }),
  )
  .output(DefaultsResult);

/** `providers.setDefaultEffort` — errors: none. */
export const setDefaultEffort = oc
  .input(commandInput({ effort: EffortLevelSchema }))
  .output(DefaultsResult);

// ---------------------------------------------------------------------------------------------
// Commands: catalogue (L04 §5.3)

/**
 * A user override over one catalogue key: a partial profile (the slug is the key and cannot be
 * overridden). An empty patch removes the user override.
 */
export const ModelProfilePatchSchema = ModelProfileObjectSchema.omit({ slug: true }).partial();
export type ModelProfilePatch = z.infer<typeof ModelProfilePatchSchema>;

/** `providers.setModelOverride` — errors: `provider.override_invalid` (the merged profile fails §2.6). */
export const setModelOverride = oc
  .input(commandInput({ catalogueKey: CatalogueKeySchema, patch: ModelProfilePatchSchema }))
  .output(commandResult(ModelProfileSchema));

/**
 * `providers.setPriceOverride`: a new `user` version from now; `rule: null` takes the person's price
 * back, and the published one counts again — errors: `provider.override_invalid`.
 */
export const setPriceOverride = oc
  .input(commandInput({ catalogueKey: CatalogueKeySchema, rule: PriceRuleSchema.nullable() }))
  .output(commandResult(PriceRuleRefSchema));

/** `providers.refreshCatalogue` (models.dev, L03 §5.11 row) — errors: `provider.catalogue_invalid`. */
export const refreshCatalogue = oc
  .input(commandInput({}))
  .output(commandResult(z.strictObject({ changedModels: Count, newPriceVersions: Count })));

export const providersContract = {
  subscriptionOptions: oc.input(NoInput).output(z.array(SubscriptionOptionSchema).max(500)),
  list,
  models,
  catalogue,
  profile,
  resolveEffort,
  defaults,
  modelUsage,
  addConnection,
  updateConnection,
  removeConnection,
  addCredential,
  updateCredential,
  setDefaultCredential,
  removeCredential,
  test,
  syncModels,
  setModelEnabled,
  discoverLocal,
  pullModel,
  pullProgress,
  cancelPull,
  refreshUsage,
  setDefault,
  setFallback,
  setDefaultEffort,
  setModelOverride,
  setPriceOverride,
  refreshCatalogue,
};

export * from './providers-access';
export * from './providers-meta';

import * as z from 'zod';
import {
  CostSourceSchema,
  EstimateReasonSchema,
  UsageEventIdSchema,
  UsagePurposeSchema,
  UsageRuntimeSchema,
  UsageSourceSchema,
  UsageStatusSchema,
} from '../entities/usage';
import { PriceRuleIdSchema } from '../entities/price';
import { idSchema } from '../schemas/ids';
import { Micro, Ms, RunRef, Text } from './shared';

/** At most 10⁹ of anything in one call (L21 §5.12). */
const Tokens = z.int().min(0).max(1_000_000_000);
const Ref = Text(64).min(1);

/**
 * A row of the ledger of a host (L21 §5.12): what happened, as it was written there. The desktop
 * computes the local hour, the billed amount and its own cost, and forces the host and the origin.
 */
export const MirroredUsageRowSchema = z
  .strictObject({
    id: UsageEventIdSchema,
    at: Ms,
    startedAt: Ms,
    /** The key the host gave it. Its first part is `runId`. */
    idempotencyKey: Text(512).min(1),
    purpose: UsagePurposeSchema,
    runtime: UsageRuntimeSchema,
    source: UsageSourceSchema,
    providerId: idSchema('prv').nullable(),
    credentialId: idSchema('crd').nullable(),
    providerBrand: Text(32).min(1),
    providerLabel: Text(80),
    modelId: Text(256).min(1),
    modelSlug: Text(200).min(1),
    modelLabel: Text(200),
    agentId: idSchema('agt').nullable(),
    conversationId: Ref.nullable(),
    sessionId: Ref.nullable(),
    runId: RunRef,
    stepId: Ref.nullable(),
    parentRunId: Ref.nullable(),
    rootRunId: Ref.nullable(),
    taskId: Ref.nullable(),
    automationId: Ref.nullable(),
    automationRunId: Ref.nullable(),
    projectId: Ref.nullable(),
    fallbackHop: z.int().min(0).max(31),
    calls: z.int().min(0).nullable(),
    inputTokens: Tokens,
    cacheReadTokens: Tokens,
    cacheWrite5mTokens: Tokens,
    cacheWrite1hTokens: Tokens,
    outputTokens: Tokens,
    reasoningTokens: Tokens,
    audioInTokens: Tokens,
    audioOutTokens: Tokens,
    imageCount: Tokens,
    toolFees: z.record(Text(64).min(1), z.number().min(0)),
    costSource: CostSourceSchema,
    costMicro: Micro.nullable(),
    priceRuleId: PriceRuleIdSchema.nullable(),
    priceRuleVersion: z.int().min(1).nullable(),
    priceTier: z.int().min(0).nullable(),
    estimated: z.boolean(),
    estimateReason: EstimateReasonSchema.nullable(),
    status: UsageStatusSchema,
    errorCode: Text(128).nullable(),
    latencyMs: z.int().min(0).nullable(),
    ttftMs: z.int().min(0).nullable(),
  })
  .refine((row) => row.idempotencyKey.split(':', 1)[0] === row.runId, {
    path: ['idempotencyKey'],
  });

export type MirroredUsageRow = z.infer<typeof MirroredUsageRowSchema>;

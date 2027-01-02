import * as z from 'zod';
import { KodaErrorSchema } from '../schemas/error';
import { EffortLevelSchema, PermissionModeSchema } from './common';
import { ToolCallKindSchema } from './message-blocks';

/**
 * Runtime declarations are shared across transports (L05 §§3.1, 3.2 and 5.9, R103). The Core
 * derives CLI enforcement rows from the selected installation and its effective policy.
 */

export const RUNTIME_KINDS = ['native', 'claude-cli', 'codex', 'copilot', 'acp'] as const;
export const RuntimeKindSchema = z.enum(RUNTIME_KINDS);

/** L05 §3.1 `InterruptReason`, with `'hold'` (L06 §4.1 row 31a). */
export const InterruptReasonSchema = z.enum([
  'user',
  'budget',
  'loop-limit',
  'shutdown',
  'kill-switch',
  'approval-expired',
  'hold',
]);

/** The row keys of the L05 §5.9 matrix, in its order. */
export const ENFORCEMENT_ROWS = [
  'approval',
  'scope',
  'denylist',
  'cli_sandbox',
  'koda_sandbox',
  'egress',
  'taint',
  'loops',
  'budgets',
  'redaction',
  'env',
  'mcp',
  'kill',
] as const;
export const EnforcementRowKeySchema = z.enum(ENFORCEMENT_ROWS);

/** M mediated · O OS sandbox of the CLI · A after the fact · N not guaranteed (L05 §5.9 legend). */
export const EnforcementLevelSchema = z.enum(['M', 'O', 'A', 'N']);

export const EnforcementRowSchema = z.object({
  guardrail: EnforcementRowKeySchema,
  level: EnforcementLevelSchema,
  /** Message key of the cell's note (`guardrails.enforcement.<runtime>.<row>`), or null. */
  noteKey: z.string().min(1).max(200).nullable(),
});

export const RuntimeCapabilitiesSchema = z.object({
  steer: z.enum(['native', 'queue']),
  resume: z.boolean(),
  compact: z.boolean(),
  oneShot: z.boolean(),
  /** Model slugs the runtime offers (L04 `ModelProfile` ids); the full profiles come from L04. */
  models: z.array(z.string().min(1).max(256)).max(500),
  permissionModes: z.array(PermissionModeSchema).min(1).max(4),
  fullAccess: z.object({
    ackRequired: z.boolean(),
    unenforced: z.array(EnforcementRowSchema).max(13),
  }),
  enforcement: z.array(EnforcementRowSchema).max(13),
});

const BlockId = z.string().min(1).max(64);
const CallId = z.string().min(1).max(128);

export const RuntimeUsageSchema = z.object({
  type: z.literal('usage.reported'),
  modelSlug: z.string().max(256),
  usage: z.record(z.string().max(64), z.number()),
  costMicro: z.number().int().min(0).optional(),
  estimated: z.boolean(),
  reportKind: z.enum(['per-call', 'per-turn', 'cumulative']),
  threadRef: z.string().max(128).optional(),
  calls: z.number().int().min(0).optional(),
  reportSeq: z.number().int().min(0),
});

export const RuntimeRateLimitSchema = z.object({
  type: z.literal('rate_limit.reported'),
  windows: z
    .array(
      z.object({
        key: z.string().max(32),
        used: z.number(),
        resetsAt: z.string().max(64).nullable(),
      }),
    )
    .max(16),
});

/** L05 §3.2: the 18 normalised events every runtime emits (`compaction.*` counts as two). */
/** What the row of a CLI's tool call says: the kind of work, the tool and what it works on. */
export const RuntimeToolViewSchema = z.object({
  kind: ToolCallKindSchema,
  /** `mcp__<server>__<tool>` for a tool of an MCP server, in every runtime. */
  name: z.string().min(1).max(128),
  target: z.string().max(512).nullable(),
});
export type RuntimeToolView = z.infer<typeof RuntimeToolViewSchema>;

export const RuntimeEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('turn.started'),
    turnId: z.string().min(1).max(64),
    model: z.string().max(256),
    effort: EffortLevelSchema.nullable(),
  }),
  z.object({ type: z.literal('text.delta'), blockId: BlockId, text: z.string() }),
  z.object({ type: z.literal('reasoning.delta'), blockId: BlockId, text: z.string() }),
  z.object({
    type: z.literal('tool.requested'),
    callId: CallId,
    tool: z.string().min(1).max(128),
    input: z.unknown(),
    riskClasses: z.array(z.string().max(16)).max(9),
    view: RuntimeToolViewSchema.optional(),
  }),
  z.object({ type: z.literal('tool.started'), callId: CallId }),
  z.object({ type: z.literal('tool.output'), callId: CallId, chunk: z.string() }),
  z.object({
    type: z.literal('tool.finished'),
    callId: CallId,
    status: z.enum(['ok', 'error', 'denied']),
    resultRef: z.string().max(128).nullable(),
    /** What a tool that failed said. It comes from the tool, so nobody may trust it. */
    message: z.string().max(4_000).optional(),
  }),
  z.object({ type: z.literal('plan.updated'), items: z.array(z.unknown()).max(100) }),
  z.object({
    type: z.literal('file.changed'),
    path: z.string().max(4_096),
    diffRef: z.string().max(128).nullable(),
  }),
  z.object({
    type: z.literal('input.requested'),
    requestId: z.string().max(64),
    schema: z.unknown(),
  }),
  RuntimeUsageSchema,
  RuntimeRateLimitSchema,
  z.object({
    type: z.literal('context.reported'),
    usedTokens: z.number().int().min(0),
    limitTokens: z.number().int().min(0),
  }),
  z.object({
    type: z.literal('compaction.started'),
    beforeTokens: z.number().int().min(0).optional(),
  }),
  z.object({
    type: z.literal('compaction.completed'),
    beforeTokens: z.number().int().min(0).optional(),
    afterTokens: z.number().int().min(0).optional(),
  }),
  z.object({
    type: z.literal('model.changed'),
    slug: z.string().max(256),
    effort: EffortLevelSchema.nullable(),
  }),
  z.object({
    type: z.literal('turn.completed'),
    turnId: z.string().min(1).max(64),
    stopReason: z.enum(['end', 'max-steps', 'interrupted', 'refusal', 'error']),
  }),
  z.object({ type: z.literal('runtime.error'), error: KodaErrorSchema }),
]);

export type RuntimeKind = z.infer<typeof RuntimeKindSchema>;
export type InterruptReason = z.infer<typeof InterruptReasonSchema>;
export type EnforcementRowKey = z.infer<typeof EnforcementRowKeySchema>;
export type EnforcementLevel = z.infer<typeof EnforcementLevelSchema>;
export type EnforcementRow = z.infer<typeof EnforcementRowSchema>;
export type RuntimeCapabilities = z.infer<typeof RuntimeCapabilitiesSchema>;
export type RuntimeEvent = z.infer<typeof RuntimeEventSchema>;

const native = (guardrail: EnforcementRowKey): EnforcementRow => ({
  guardrail,
  level: 'M',
  noteKey: null,
});

/**
 * Only native mediation is independent of the installation. The CLI sandbox row applies to
 * external processes alone (L05 §5.9).
 */
export const ENFORCEMENT_MATRIX: Readonly<Partial<Record<RuntimeKind, readonly EnforcementRow[]>>> =
  {
    native: ENFORCEMENT_ROWS.filter((row) => row !== 'cli_sandbox').map(native),
  };

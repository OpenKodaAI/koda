import { MemoryEntrySchema } from './memory';
import { KnowledgeItemSchema } from './knowledge';
import { SkillSchema } from './skills';
import { ArtifactSchema } from './artifacts';
import * as z from 'zod';
import { KeyTextSchema } from '../text';
import {
  AGENT_LIMITS,
  AgentActivitySchema,
  AgentCountsSchema,
  AgentIdSchema,
  AgentIsoTimeSchema as IsoTime,
  AgentLimitsSchema,
  AgentMoodSchema,
  AgentPermissionsSchema,
  AgentStateSchema,
  AgentStorageSummarySchema,
  AgentToolGrantsSchema,
  CompactPolicySchema,
  MascotSpecSchema,
  ModelRefSchema as ModelRef,
  ModelStatusSchema,
  ReasoningEffortSchema,
} from './agent-parts';
import { idSchema } from '../schemas/ids';

/**
 * Agents (L10 §2, §3, §5.1, §11), M1 subset. Timestamps are stored as ms and exposed as ISO-8601
 * (L00 §4.1). The collections of the full `Agent` view (`memory` L11, `knowledge` L13, `skills`
 * L12, `routines` L18, `artifacts` L14) and `stats` (L21) join with their owners, compatibly;
 * until then `counts` reports 0 for them. Run-derived fields (`mood`, `workingCount`,
 * `contextUsage`) are read from the agent's live facts (L10 §5.6, the same source as `agents.live`);
 * `activity` stays null here (its params are filtered per principal on `agents.live`). Storage usage (L02 `agent_storage_usage`) is M4: `usedBytes`/`status` are
 * null until then.
 *
 * The public module of the agent entities: ids, limits, enums and nested parts are in
 * `agent-parts.ts`, the creation form, templates, starters and `AgentPatch` in `agent-form.ts`,
 * and the §5.1 validation (pure, shared by the renderer and `agents.validate`, AC 2) in
 * `agent-validation.ts`; this file re-exports all three.
 */

export * from './agent-parts';
export * from './agent-form';
export * from './agent-validation';

// ---------------------------------------------------------------------------------------------
// Agent views (§3.1, §5.6, §11)

export const AgentSummarySchema = z.object({
  id: AgentIdSchema,
  rev: z.number().int().min(1),
  state: AgentStateSchema,
  name: z.string().min(1).max(AGENT_LIMITS.nameMax),
  role: z.string().min(1).max(AGENT_LIMITS.roleMax),
  description: z.string().max(AGENT_LIMITS.descriptionMax),
  mascot: MascotSpecSchema,
  mood: AgentMoodSchema,
  /** §5.6.2; null when idle (always null in M1). */
  activity: KeyTextSchema.nullable(),
  providerId: idSchema('prv').nullable(),
  modelId: ModelRef.nullable(),
  credentialId: idSchema('crd').nullable(),
  modelStatus: ModelStatusSchema,
  effort: ReasoningEffortSchema,
  fallbackModelId: ModelRef.nullable(),
  fallbackAllowCrossing: z.boolean(),
  /** Null = provider default. */
  temperature: z.number().nullable(),
  /** Null = model default capped at 16 000. */
  maxOutputTokens: z.number().int().nullable(),
  autoCompact: CompactPolicySchema,
  memoryEnabled: z.boolean(),
  knowledgeAutoInject: z.boolean(),
  tools: AgentToolGrantsSchema,
  /** Library skill names this agent switched off (L12). */
  disabledSkills: z.array(z.string().min(1).max(128)).max(500),
  permissions: AgentPermissionsSchema,
  storage: AgentStorageSummarySchema,
  limits: AgentLimitsSchema,
  /** Non-terminal runs of the agent (the same count as `agents.live` `workingCount`). */
  workingCount: z.number().int().min(0),
  /**
   * 0–1, 3 decimals: the used share of the window of the session the agent's context bar shows
   * (the `agents.live` snapshot). `null` = unknown (no snapshot yet), never an invented 0.
   */
  contextUsage: z.number().min(0).max(1).nullable(),
  counts: AgentCountsSchema,
  createdAt: IsoTime,
  updatedAt: IsoTime,
});
export type AgentSummary = z.infer<typeof AgentSummarySchema>;

/**
 * The two figures of the overview that are not in the usage ledger, for the last seven local days
 * (L10 §5.6.3). Tokens and money come from `usage.agentStats` (R4506).
 */
export const AgentStatsSchema = z.strictObject({
  messages: z.int().min(0),
  tasksDone: z.int().min(0),
});
export type AgentStats = z.infer<typeof AgentStatsSchema>;

/** `agents.get`: the summary plus current instructions and the newest 20 activity rows. */
export const AgentSchema = AgentSummarySchema.extend({
  instructions: z.string().max(AGENT_LIMITS.instructionsMax),
  instructionsVersion: z.number().int().min(1),
  memory: z.array(MemoryEntrySchema).optional(),
  knowledge: z.array(KnowledgeItemSchema).optional(),
  skills: z.array(SkillSchema).optional(),
  artifacts: z.array(ArtifactSchema).optional(),
  recentActivity: z.array(AgentActivitySchema).max(AGENT_LIMITS.recentActivityMax),
  stats: AgentStatsSchema.optional(),
});
export type Agent = z.infer<typeof AgentSchema>;

/** A deleted agent as other modules still name it (§2 `agent_tombstones`). */
export const AgentTombstoneSchema = z.object({
  id: AgentIdSchema,
  name: z.string().min(1).max(AGENT_LIMITS.nameMax),
  mascot: MascotSpecSchema,
  deletedAt: IsoTime,
});

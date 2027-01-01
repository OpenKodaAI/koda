import * as z from 'zod';
import { ModelIdSchema, ModelSlugSchema } from './model';
import { idSchema } from '../schemas/ids';
import { KeyTextSchema } from '../text';
import { EffortLevelSchema, PERMISSION_MODES, PermissionModeSchema } from './common';

/**
 * Agents (L10 §2, §5.1): ids, limits, enums and the nested parts of an agent. Re-exported by
 * `entities/agent.ts`, which is the public module.
 */

/** ISO-8601 time on the wire (L00 §4.1). */
export const AgentIsoTimeSchema = z.iso.datetime();
const IsoTime = AgentIsoTimeSchema;

export const AgentIdSchema = idSchema('agt');
export const TemplateIdSchema = idSchema('tpl');
export const DraftIdSchema = idSchema('drf');

/** Ranges of L10 §2 and §5.1. Character counts are UTF-16 lengths, as the renderer measures. */
export const AGENT_LIMITS = {
  nameMax: 32,
  roleMax: 40,
  descriptionMax: 280,
  instructionsMin: 20,
  instructionsMax: 50_000,
  mascotSeedMax: 64,
  templateNameMax: 48,
  extraDirsMax: 20,
  taskLimit: { min: 1, max: 8 },
  maxSteps: { min: 5, max: 500 },
  maxRunMinutes: { min: 1, max: 240 },
  temperature: { min: 0, max: 2 },
  maxOutputTokensMin: 256,
  /** 100 MiB – 1 TiB (L02 §5.12); null = unlimited. */
  storageLimitBytes: { min: 104_857_600, max: 1_099_511_627_776 },
  defaultStorageLimitBytes: 5_368_709_120,
  /** Non-archived agents, and all agents including archived (§5.1). */
  workspaceActiveMax: 200,
  workspaceTotalMax: 1_000,
  templatesMax: 200,
  /** Newest 50 kept, plus version 1 (§2). */
  instructionVersionsMax: 51,
  recentActivityMax: 20,
} as const;

/** Portability uses a slug, installed connections use the qualified L04 ID. */
export const ModelRefSchema = ModelSlugSchema.or(ModelIdSchema);
export const AgentPathSchema = z.string().min(1).max(4_096);
const PathString = AgentPathSchema;

// ---------------------------------------------------------------------------------------------
// Enums

export const MASCOT_SHAPES = [
  'circle',
  'square',
  'diamond',
  'cloud',
  'drop',
  'capsule',
  'star',
  'bean',
] as const;
export const MASCOT_HUES = [
  'coral',
  'tangerine',
  'honey',
  'moss',
  'mint',
  'lagoon',
  'sky',
  'iris',
  'orchid',
  'cocoa',
  'fog',
] as const;
export const MASCOT_ACCESSORIES = [
  'none',
  'cap',
  'tophat',
  'beanie',
  'crown',
  'glasses',
  'sunglasses',
  'monocle',
  'earring',
  'cigar',
  'bowtie',
  'scarf',
  'headphones',
  'tuft',
  'moustache',
] as const;

export const MascotSeedSchema = z.string().regex(/^[a-z0-9-]{1,64}$/);
export const MascotSpecSchema = z.strictObject({
  seed: MascotSeedSchema,
  shape: z.enum(MASCOT_SHAPES),
  hue: z.enum(MASCOT_HUES),
  accessory: z.enum(MASCOT_ACCESSORIES),
});
export type MascotSpec = z.infer<typeof MascotSpecSchema>;

export const AgentMoodSchema = z.enum([
  'idle',
  'thinking',
  'working',
  'speaking',
  'success',
  'error',
  'waiting',
  'sleeping',
]);
/** The agent's reasoning effort: L04 §2.6 `EffortLevel` (`entities/common.ts`). */
export const ReasoningEffortSchema = EffortLevelSchema;

/** L09 §5.1 mode order (`entities/common.ts`); the same enum as a conversation's override. */
export const AGENT_PERMISSION_MODES = PERMISSION_MODES;
export const AgentPermissionModeSchema = PermissionModeSchema;
/** L09 §5.6 audience order, narrowest first. */
export const AUDIENCES = ['only-me', 'workspace', 'anyone'] as const;
export const AudienceSchema = z.enum(AUDIENCES);
/** §2 `external_memory`, narrowest first. */
export const EXTERNAL_MEMORY_LEVELS = ['off', 'pinned', 'pinned-and-recall'] as const;
export const ExternalMemorySchema = z.enum(EXTERNAL_MEMORY_LEVELS);
/** §2 `browser_profile`: `shared`, `own` or an L23 profile id. */
export const BrowserProfileSchema = z.union([z.enum(['shared', 'own']), idSchema('bpr')]);

/** §4.1. `deleting` rows are never returned. */
export const AgentStateSchema = z.enum(['active', 'paused', 'archived']);
/** §6: `unknown` until L04's catalogue is served (M2); `missing` when no model is chosen. */
export const ModelStatusSchema = z.enum(['ok', 'missing', 'provider-disconnected', 'unknown']);
export const CompactPolicySchema = z.enum(['auto', 'off']);

// ---------------------------------------------------------------------------------------------
// Nested parts

/** L16 catalogue integration id (`github`, `slack`…), not a prefixed id. */
export const IntegrationIdSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
export const TOOL_ACCESS_LEVELS = ['off', 'read', 'write'] as const;
export const AgentToolGrantSchema = z.strictObject({
  integrationId: IntegrationIdSchema,
  access: z.enum(TOOL_ACCESS_LEVELS),
  requiresApproval: z.boolean(),
});
/** An agent's tool grants (§2 `agent_tools`). */
export const AgentToolGrantsSchema = z.array(AgentToolGrantSchema).max(200);

/** §5.5.1 `external_runtime_acks` entry; rows hold letters `A` or `N` (L05 §2.5: M = O < A < N). */
export const RuntimeAckRowSchema = z.strictObject({
  key: z.enum(['approval', 'scope', 'denylist']),
  letter: z.enum(['A', 'N']),
});
export const ExternalRuntimeAckSchema = z.strictObject({
  runtime: z.string().min(1).max(64),
  /** `local` or a `hst_` id. */
  targetKey: z.union([z.literal('local'), idSchema('hst')]),
  rows: z.array(RuntimeAckRowSchema).min(1).max(3),
});
export const ExternalRuntimeAcksSchema = z.array(ExternalRuntimeAckSchema).max(64);
const RuntimeAcks = ExternalRuntimeAcksSchema;

export const AgentPermissionsSchema = z.object({
  mode: AgentPermissionModeSchema,
  canSendMessages: z.boolean(),
  canSpendMoney: z.boolean(),
  canDeleteFiles: z.boolean(),
  canPublish: z.boolean(),
  audience: AudienceSchema,
  browserProfile: BrowserProfileSchema,
  externalMemory: ExternalMemorySchema,
  externalKnowledge: z.boolean(),
  externalRuntimeAcks: RuntimeAcks,
});
export type AgentPermissions = z.infer<typeof AgentPermissionsSchema>;

export const ExtraDirSchema = z.strictObject({
  path: PathString,
  access: z.enum(['read', 'write']),
});

/** Storage settings of the agent row plus the usage summary (null until M4, L02 §5.12). */
export const AgentStorageSummarySchema = z.object({
  limitBytes: z.number().int().min(0).nullable(),
  outputDir: PathString,
  restrictToOutputDir: z.boolean(),
  extraDirs: z.array(ExtraDirSchema).max(AGENT_LIMITS.extraDirsMax),
  usedBytes: z.number().int().min(0).nullable(),
  status: z.enum(['ok', 'near', 'full']).nullable(),
});

export const AgentLimitsSchema = z.object({
  taskLimit: z.number().int(),
  maxSteps: z.number().int(),
  maxRunMinutes: z.number().int(),
});

/** §3.1: per-collection counts of `AgentSummary`; 0 until each owner exists. */
export const AgentCountsSchema = z.object({
  memory: z.number().int().min(0),
  knowledge: z.number().int().min(0),
  skills: z.number().int().min(0),
  routines: z.number().int().min(0),
  artifacts: z.number().int().min(0),
});

/** §2 `agent_activity` row (`ActivityRow`); `summary` is a message ref (§11, §5.6.4). */
export const AgentActivitySchema = z.object({
  /** `evt_` id of the source event, or `<evt_>:<stepId>` for tool rows. */
  id: z.string().min(1).max(160),
  at: IsoTime,
  kind: z.enum(['message', 'task', 'routine', 'memory', 'error', 'tool']),
  summary: KeyTextSchema,
  ref: z.object({ type: z.string().min(1).max(32), id: z.string().min(1).max(128) }).nullable(),
});
export type AgentActivity = z.infer<typeof AgentActivitySchema>;

/** §2 `agent_instruction_versions` (`agents.instructionVersions` item). */
export const InstructionAuthorSchema = z.enum(['user', 'import', 'template']);
export const InstructionVersionSchema = z.object({
  version: z.number().int().min(1),
  author: InstructionAuthorSchema,
  createdAt: IsoTime,
  text: z.string().max(AGENT_LIMITS.instructionsMax),
});
export type InstructionVersion = z.infer<typeof InstructionVersionSchema>;

import { KnowledgeMediaOptions } from './knowledge';
import { UploadIdSchema } from './uploads';
import { PathGrantSchema } from '../schemas/path-grant';
import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import {
  AGENT_LIMITS,
  AgentIsoTimeSchema as IsoTime,
  AgentPathSchema as PathString,
  AgentPermissionModeSchema,
  AgentToolGrantSchema,
  AgentToolGrantsSchema,
  AudienceSchema,
  BrowserProfileSchema,
  CompactPolicySchema,
  DraftIdSchema,
  ExternalMemorySchema,
  ExternalRuntimeAcksSchema as RuntimeAcks,
  ExtraDirSchema,
  IntegrationIdSchema,
  MascotSpecSchema,
  ModelRefSchema as ModelRef,
  ReasoningEffortSchema,
  TemplateIdSchema,
} from './agent-parts';

/**
 * L10 §3.1, §4.2, §5.2, §5.8, §5.10: the creation form and its draft, templates, onboarding
 * starters and `AgentPatch`. Re-exported by `entities/agent.ts`.
 */

// ---------------------------------------------------------------------------------------------
// Creation form and draft (§3.1, §4.2, §5.2)

export const CREATION_STEPS = ['start', 'identity', 'brain', 'abilities', 'review'] as const;
export const CreationStepSchema = z.enum(CREATION_STEPS);
export type CreationStep = z.infer<typeof CreationStepSchema>;

/** A skill the new agent will own (L12 creates it at create time; fake port until M4). */
export const FormSkillSchema = z.strictObject({
  name: z.string().min(1).max(64),
  title: z.string().max(120),
  description: z.string().max(1_024),
  instructions: z.string().max(AGENT_LIMITS.instructionsMax),
  files: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(255),
        uploadId: UploadIdSchema.optional(),
        sizeBytes: z.number().int().min(0),
      }),
    )
    .max(100),
  tools: z.array(IntegrationIdSchema).max(64),
});

/** A knowledge item added in the form (L13 ingests it after commit; M4). */
export const FormKnowledgeItemSchema = z.strictObject({
  ...KnowledgeMediaOptions,
  kind: z.enum(['file', 'link', 'folder', 'repo']),
  name: z.string().min(1).max(255),
  location: z.string().max(4_096),
  uploadId: UploadIdSchema.optional(),
  grant: PathGrantSchema.optional(),
  sizeBytes: z.number().int().min(0).optional(),
  source: z
    .strictObject({
      brand: z.string().min(1).max(32),
      itemCount: z.number().int().min(0),
      sync: z.literal('daily'),
    })
    .optional(),
});

/** §2 permission columns a desktop form may set; absent = the §5.2 defaults. */
export const FormPermissionsSchema = z.strictObject({
  mode: AgentPermissionModeSchema,
  canSendMessages: z.boolean(),
  canSpendMoney: z.boolean(),
  canDeleteFiles: z.boolean(),
  canPublish: z.boolean(),
  audience: AudienceSchema,
});

/**
 * `CreationForm` (`AgentForm`): the shape only, so a draft saves whatever the user typed.
 * Lengths are capped loosely; `validateForm` reports the §5.1 rules. `providerId`/`modelId` are
 * `''` while unchosen.
 */
export const CreationFormSchema = z.strictObject({
  templateId: TemplateIdSchema.nullable(),
  name: z.string().max(256),
  role: z.string().max(256),
  description: z.string().max(4_096),
  mascot: z.strictObject({
    seed: z.string().max(256),
    shape: z.string().max(32),
    hue: z.string().max(32),
    accessory: z.string().max(32),
  }),
  providerId: z.string().max(128),
  modelId: ModelRef.or(z.literal('')),
  effort: ReasoningEffortSchema,
  instructions: z.string().max(100_000),
  tools: z.array(AgentToolGrantSchema).max(200),
  skills: z.array(FormSkillSchema).max(100),
  disabledSkills: z.array(z.string().min(1).max(128)).max(500),
  knowledge: z.array(FormKnowledgeItemSchema).max(200),
  permissions: FormPermissionsSchema.optional(),
});
export type CreationForm = z.infer<typeof CreationFormSchema>;

/** `agents.draft` output: this client's open draft (§4.2). */
export const AgentDraftSchema = z.object({
  id: DraftIdSchema,
  step: CreationStepSchema,
  form: CreationFormSchema,
});
export type AgentDraft = z.infer<typeof AgentDraftSchema>;

// ---------------------------------------------------------------------------------------------
// Templates (§2, §5.8)

export const TemplateNameSchema = z
  .string()
  .max(256)
  .refine((s) => s.trim().length >= 1 && s.trim().length <= AGENT_LIMITS.templateNameMax);

export const AgentTemplateSchema = z.object({
  id: TemplateIdSchema,
  name: z.string().min(1).max(AGENT_LIMITS.templateNameMax),
  role: z.string().max(AGENT_LIMITS.roleMax),
  description: z.string().max(AGENT_LIMITS.descriptionMax),
  mascot: MascotSpecSchema,
  /** Skill names: enabled non-built-in library skills plus the snapshot's names. */
  skills: z.array(z.string().min(1).max(128)).max(200),
  /** Snapshot of the source agent's own skills (`agent_template_skills`); `[]` until L12 (M4). */
  skillSnapshots: z.array(FormSkillSchema).max(100),
  savedAt: IsoTime,
  providerId: idSchema('prv').nullable(),
  modelId: ModelRef.nullable(),
  effort: ReasoningEffortSchema.nullable(),
  instructions: z.string().max(AGENT_LIMITS.instructionsMax).nullable(),
  tools: AgentToolGrantsSchema.nullable(),
});
export type AgentTemplate = z.infer<typeof AgentTemplateSchema>;

// ---------------------------------------------------------------------------------------------
// Onboarding starters (§5.10)

export const STARTER_IDS = ['lead', 'builder', 'reviewer', 'ci', 'researcher', 'analyst'] as const;
export const StarterIdSchema = z.enum(STARTER_IDS);
export const StarterAgentSchema = z.object({
  id: StarterIdSchema,
  /** English fallback; the renderer translates by id. */
  name: z.string().min(1).max(AGENT_LIMITS.nameMax),
  role: z.string().min(1).max(AGENT_LIMITS.roleMax),
  mascot: MascotSpecSchema,
});
export type StarterAgent = z.infer<typeof StarterAgentSchema>;

// ---------------------------------------------------------------------------------------------
// AgentPatch (§3.2): exact §2/§5.1 ranges; uniqueness, model availability and folder rules are
// checked by the Core (`validatePatch` below plus L09/L03 folder checks).

function trimmedLength(min: number, max: number) {
  return z
    .string()
    .max(max * 4 + 1_024)
    .refine((s) => {
      const n = s.trim().length;
      return n >= min && n <= max;
    }, `expected ${min}–${max} characters after trimming`);
}

const intIn = (r: { min: number; max: number }) => z.number().int().min(r.min).max(r.max);

export const AgentNameSchema = trimmedLength(1, AGENT_LIMITS.nameMax);
export const AgentRoleSchema = trimmedLength(1, AGENT_LIMITS.roleMax);
export const InstructionsSchema = trimmedLength(
  AGENT_LIMITS.instructionsMin,
  AGENT_LIMITS.instructionsMax,
);

export const AgentPatchSchema = z
  .strictObject({
    name: AgentNameSchema,
    role: AgentRoleSchema,
    description: z.string().max(AGENT_LIMITS.descriptionMax),
    mascot: MascotSpecSchema,
    providerId: idSchema('prv'),
    modelId: ModelRef,
    /** Null = the connection's default credential. */
    credentialId: idSchema('crd').nullable(),
    effort: ReasoningEffortSchema,
    fallbackModelId: ModelRef.nullable(),
    fallbackAllowCrossing: z.boolean(),
    temperature: z
      .number()
      .min(AGENT_LIMITS.temperature.min)
      .max(AGENT_LIMITS.temperature.max)
      .nullable(),
    /** Upper bound is the model's maximum (L04), checked by the Core. */
    maxOutputTokens: z
      .number()
      .int()
      .min(AGENT_LIMITS.maxOutputTokensMin)
      .max(10_000_000)
      .nullable(),
    autoCompact: CompactPolicySchema,
    instructions: InstructionsSchema,
    memoryEnabled: z.boolean(),
    knowledgeAutoInject: z.boolean(),
    /** Rows to set, one per integration; integrations not listed keep their grant. */
    tools: AgentToolGrantsSchema,
    /** Replaces the whole list (§5.5.1); adding an entry widens, removing narrows. */
    externalRuntimeAcks: RuntimeAcks,
    disabledSkills: z.array(z.string().min(1).max(128)).max(500),
    permissions: z
      .strictObject({
        mode: AgentPermissionModeSchema,
        canSendMessages: z.boolean(),
        canSpendMoney: z.boolean(),
        canDeleteFiles: z.boolean(),
        canPublish: z.boolean(),
        audience: AudienceSchema,
        browserProfile: BrowserProfileSchema,
        externalMemory: ExternalMemorySchema,
        externalKnowledge: z.boolean(),
      })
      .partial(),
    storage: z
      .strictObject({
        limitBytes: intIn(AGENT_LIMITS.storageLimitBytes).nullable(),
        outputDir: PathString,
        restrictToOutputDir: z.boolean(),
        extraDirs: z.array(ExtraDirSchema).max(AGENT_LIMITS.extraDirsMax),
      })
      .partial(),
    limits: z
      .strictObject({
        taskLimit: intIn(AGENT_LIMITS.taskLimit),
        maxSteps: intIn(AGENT_LIMITS.maxSteps),
        maxRunMinutes: intIn(AGENT_LIMITS.maxRunMinutes),
      })
      .partial(),
  })
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, 'empty patch');
export type AgentPatch = z.infer<typeof AgentPatchSchema>;

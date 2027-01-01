import type {
  Agent as CoreAgent,
  AgentPatch,
  AgentSummary,
  AgentTemplate as CoreTemplate,
  CreationForm as CoreForm,
} from '@koda/contracts/entities/agent';
import type { Agent, AgentTemplate, MessageRef } from '@/domain';
import { coreEntityId, coreModelId, legacyEntityId, legacyModelId } from '../legacy/fixture-ids';
import { agentRuntimeView, applyRuntimePatch, type AgentRuntimeView } from './agent-runtime';
import type { AgentExtras } from './agent-extras';

/**
 * The agent view mapper (L30 §5.3): the contract's `AgentSummary`/`Agent` (L10 §3.1) as the
 * screens' `Agent` view. The view's collections that later milestones own come from
 * `AgentExtras`. On the web target ids are the fixture slugs the unmigrated screens route by
 * (`legacyEntityId`); `coreId` is always the contract id.
 */
export interface AgentView extends Agent, AgentRuntimeView {
  knowledgeAutoInject?: boolean;
  /** L23 §5.2. Beside `permissions`, so that a change of another permission does not send it. */
  browserProfile?: CoreAgent['permissions']['browserProfile'];
  coreId: CoreAgent['id'];
  rev: number;
  state: CoreAgent['state'];
  fallbackModelId: string | null;
  /** Null = provider default (L10 §2). */
  temperature: number | null;
  /** Null = model default. */
  maxOutputTokens: number | null;
  autoCompact: boolean;
  /** L10 §2: runs at once, and the steps and minutes of one run. */
  limits: CoreAgent['limits'];
  /** False while storage usage is unknown (the Core reports it from M4). */
  usageKnown: boolean;
}

export type Translate = (ref: MessageRef) => string;

const noText: Translate = () => '';

const ZERO_BREAKDOWN = { artifacts: 0, memory: 0, knowledge: 0, cache: 0 };

function collections(row?: CoreAgent) {
  return {
    memory: row?.memory ?? [],
    knowledge: row?.knowledge ?? [],
    skills: (row?.skills ?? []).map((item) =>
      item.agentId ? { ...item, agentId: legacyEntityId(item.agentId) } : item,
    ),
    artifacts: (row?.artifacts ?? []).map((item) => ({
      ...item,
      agentId: legacyEntityId(item.agentId),
    })),
  };
}
export function toAgentView(
  row: AgentSummary | CoreAgent,
  extras: AgentExtras,
  translate: Translate = noText,
): AgentView {
  const detailed = 'instructions' in row;
  const activity = row.activity ? translate(row.activity) : extras.activity;
  const stats = (detailed ? row.stats : undefined) ?? extras.stats;
  return {
    id: legacyEntityId(row.id),
    counts: row.counts,
    ...agentRuntimeView(row),
    knowledgeAutoInject: row.knowledgeAutoInject,
    browserProfile: row.permissions.browserProfile,
    coreId: row.id,
    rev: row.rev,
    state: row.state,
    name: row.name,
    role: row.role,
    description: row.description,
    mascot: row.mascot,
    mood: row.mood,
    ...(activity ? { activity } : {}),
    providerId: row.providerId ? legacyEntityId(row.providerId) : '',
    modelId: row.modelId ? legacyModelId(row.modelId) : '',
    effort: row.effort as Agent['effort'],
    instructions: detailed ? row.instructions : '',
    memoryEnabled: row.memoryEnabled,
    ...collections(detailed ? row : undefined),
    tools: row.tools,
    disabledSkills: row.disabledSkills,
    // The rows come from `routines.list` (L18 §3.1); no screen reads them from the agent.
    routines: [],
    storage: {
      usedBytes: row.storage.usedBytes ?? 0,
      limitBytes: row.storage.limitBytes,
      breakdown: ZERO_BREAKDOWN,
      outputDir: row.storage.outputDir,
      restrictToOutputDir: row.storage.restrictToOutputDir,
      extraDirs: row.storage.extraDirs,
    },
    usageKnown: row.storage.usedBytes !== null,
    permissions: {
      mode: row.permissions.mode as Agent['permissions']['mode'],
      canSendMessages: row.permissions.canSendMessages,
      canSpendMoney: row.permissions.canSpendMoney,
      canDeleteFiles: row.permissions.canDeleteFiles,
      canPublish: row.permissions.canPublish,
      audience: row.permissions.audience,
    },
    // The feed is `agents.activity`, one page after the other (`ActivityTimeline`).
    recentActivity: [],
    contextUsage: extras.contextUsage ?? row.contextUsage,
    workingCount: extras.workingCount ?? row.workingCount,
    createdAt: row.createdAt,
    ...(stats ? { stats } : {}),
    fallbackModelId: row.fallbackModelId ? legacyModelId(row.fallbackModelId) : row.fallbackModelId,
    temperature: row.temperature,
    maxOutputTokens: row.maxOutputTokens,
    autoCompact: row.autoCompact === 'auto',
    limits: row.limits,
  };
}

/** The contract id of a provider the screens name by fixture slug (web), else as is. */
export function coreProviderId(id: string): string {
  return id ? coreEntityId('prv', id) : id;
}

export function toTemplateView(row: CoreTemplate): AgentTemplate {
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    description: row.description,
    mascot: row.mascot,
    skills: row.skills,
    savedAt: row.savedAt,
    ...(row.providerId ? { providerId: legacyEntityId(row.providerId) } : {}),
    ...(row.modelId ? { modelId: legacyModelId(row.modelId) } : {}),
    ...(row.effort ? { effort: row.effort as AgentTemplate['effort'] & string } : {}),
    ...(row.instructions !== null ? { instructions: row.instructions } : {}),
    ...(row.tools ? { tools: row.tools } : {}),
  };
}

/** The renderer's creation form, in the screens' shapes (`features/agents/lib/creation`). */
export interface FormLike {
  templateId: string | null;
  name: string;
  role: string;
  description: string;
  mascot: Agent['mascot'];
  providerId: string;
  modelId: string;
  effort: Agent['effort'];
  instructions: string;
  tools: Agent['tools'];
  skills: {
    name: string;
    title: string;
    description: string;
    instructions: string;
    files: { name: string; sizeBytes: number; uploadId?: string }[];
    tools: string[];
  }[];
  disabledSkills: string[];
  knowledge: Agent['knowledge'];
}

/** `CreationForm` of the contract (L10 §3.1) from the screens' form. */
export function toCoreForm(form: FormLike): CoreForm {
  return {
    templateId: (form.templateId as CoreForm['templateId']) ?? null,
    name: form.name,
    role: form.role,
    description: form.description,
    mascot: form.mascot,
    providerId: coreProviderId(form.providerId),
    modelId: coreModelId(form.modelId),
    effort: form.effort as CoreForm['effort'],
    instructions: form.instructions,
    tools: form.tools,
    skills: form.skills.map((skill) => ({
      name: skill.name,
      title: skill.title,
      description: skill.description,
      instructions: skill.instructions,
      files: skill.files.map((file) => ({
        name: file.name,
        sizeBytes: file.sizeBytes,
        ...(file.uploadId ? { uploadId: file.uploadId as `upl_${string}` } : {}),
      })),
      tools: skill.tools,
    })),
    disabledSkills: form.disabledSkills,
    knowledge: form.knowledge.map((item) => ({
      kind: item.kind,
      name: item.name,
      location: item.location,
      ...(item.uploadId
        ? {
            uploadId: item.uploadId as `upl_${string}`,
            readImages: item.readImages,
            ...(item.readImages === 'model' && item.ocrModelId
              ? { ocrModelId: item.ocrModelId }
              : {}),
            transcribeMedia: item.transcribeMedia,
          }
        : {}),
      ...(item.grant ? { grant: item.grant } : {}),
      ...(item.sizeBytes === undefined ? {} : { sizeBytes: item.sizeBytes }),
      ...(item.source ? { source: { ...item.source } } : {}),
    })),
  };
}

/**
 * An `agents.update` patch (L10 §3.2) for the changed keys of an edited view. Usage figures are
 * never sent (they are read-only).
 */
export function agentPatch(draft: AgentView, changed: readonly string[]): AgentPatch {
  const patch: AgentPatch = {};
  const has = (key: string) => changed.includes(key);
  for (const key of [
    'name',
    'role',
    'description',
    'mascot',
    'memoryEnabled',
    'temperature',
    'maxOutputTokens',
  ] as const) {
    if (has(key)) Object.assign(patch, { [key]: draft[key] });
  }
  if (has('effort')) patch.effort = draft.effort as AgentPatch['effort'] & string;
  if (has('instructions')) patch.instructions = draft.instructions;
  if (has('providerId') || has('modelId')) {
    patch.providerId = coreProviderId(draft.providerId) as AgentPatch['providerId'] & string;
    patch.modelId = coreModelId(draft.modelId);
  }
  if (has('tools')) patch.tools = draft.tools;
  if (has('knowledgeAutoInject') && draft.knowledgeAutoInject !== undefined)
    patch.knowledgeAutoInject = draft.knowledgeAutoInject;
  if (has('disabledSkills')) patch.disabledSkills = draft.disabledSkills;
  if (has('permissions')) patch.permissions = { ...draft.permissions };
  // A paired device needs an approval for it (`isSensitivePatch`), so only a change goes out.
  if (has('browserProfile') && draft.browserProfile !== undefined)
    patch.permissions = { ...patch.permissions, browserProfile: draft.browserProfile };
  applyRuntimePatch(patch, draft, has);
  if (has('storage')) {
    patch.storage = {
      limitBytes: draft.storage.limitBytes,
      outputDir: draft.storage.outputDir,
      restrictToOutputDir: draft.storage.restrictToOutputDir,
      extraDirs: draft.storage.extraDirs,
    };
  }
  if (has('fallbackModelId')) {
    patch.fallbackModelId = draft.fallbackModelId && coreModelId(draft.fallbackModelId);
  }

  if (has('limits')) patch.limits = { ...draft.limits };
  if (has('autoCompact')) patch.autoCompact = draft.autoCompact ? 'auto' : 'off';
  return patch;
}

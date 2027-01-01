import {
  AGENT_LIMITS,
  AgentSchema,
  AgentSummarySchema,
  ExternalRuntimeAcksSchema,
  MascotSpecSchema,
  type Agent,
  type AgentActivity,
  type AgentSummary,
  type MascotSpec,
} from '@koda/contracts/entities/agent';
import { KodaError, toIso } from '../kernel';
import type {
  AgentContent,
  AgentCoveredWrites,
  AgentLiveFactsPort,
  IntegrationGrants,
  ModelCatalog,
  ModelStatus,
  SkillsPort,
} from './ports';
import { pageFacts, type PageFacts } from './page-facts';
import type { AgentRow, AgentStore } from './store';

/** Builds the `AgentSummary` and `Agent` views of a row (L10 §3.1, §5.6), M1 subset. */

export interface ViewDeps {
  store: AgentStore;
  accounting: AgentContent['accounting'];
  covered?: AgentCoveredWrites | undefined;
  catalog: ModelCatalog;
  skills: SkillsPort;
  grants: IntegrationGrants;
  live: AgentLiveFactsPort;
  recentActivity(agentId: string, limit: number): AgentActivity[];
}

export function mascotOf(row: {
  mascot_seed: string;
  mascot_shape: string;
  mascot_hue: string;
  mascot_accessory: string;
}): MascotSpec {
  return MascotSpecSchema.parse({
    seed: row.mascot_seed,
    shape: row.mascot_shape,
    hue: row.mascot_hue,
    accessory: row.mascot_accessory,
  });
}

/** §6: `missing` without a chosen model; otherwise L04's answer (`unknown` in M1). */
export function modelStatusOf(row: AgentRow, catalog: ModelCatalog): ModelStatus {
  if (!row.provider_id || !row.model_id) return 'missing';
  return catalog.status(row.provider_id, row.model_id);
}

function runtimeAcks(raw: string): AgentSummary['permissions']['externalRuntimeAcks'] {
  const parsed = ExternalRuntimeAcksSchema.safeParse(JSON.parse(raw));
  // A stored value the schema refuses is read as the narrowest value (§2 default).
  return parsed.success ? parsed.data : [];
}

export function permissionsOf(row: AgentRow): AgentSummary['permissions'] {
  return {
    mode: row.perm_mode as AgentSummary['permissions']['mode'],
    canSendMessages: row.perm_send === 1,
    canSpendMoney: row.perm_spend === 1,
    canDeleteFiles: row.perm_delete === 1,
    canPublish: row.perm_publish === 1,
    audience: row.perm_audience as AgentSummary['permissions']['audience'],
    browserProfile: row.browser_profile as AgentSummary['permissions']['browserProfile'],
    externalMemory: row.external_memory as AgentSummary['permissions']['externalMemory'],
    externalKnowledge: row.external_knowledge === 1,
    externalRuntimeAcks: runtimeAcks(row.external_runtime_acks),
  };
}

const liveKey = (row: AgentRow) => ({ id: row.id, paused: row.state === 'paused' });

/** A page of agents, with one statement per kind of fact (R5686). */
export function summariesOf(rows: readonly AgentRow[], deps: ViewDeps): AgentSummary[] {
  const facts = pageFacts(rows.map(liveKey), deps);
  return rows.map((row) => summaryOf(row, deps, facts));
}

export function summaryOf(
  row: AgentRow,
  deps: ViewDeps,
  facts: PageFacts = pageFacts([liveKey(row)], deps),
): AgentSummary {
  if (row.state === 'deleting') throw new KodaError('agent.not_found');
  // §5.6: the agent's live facts, as `agents.live` streams them (adv-m3 renderer #1).
  const live = facts.live(liveKey(row));
  const summary = {
    id: row.id,
    rev: row.rev,
    state: row.state,
    name: row.name,
    role: row.role,
    description: row.description,
    mascot: mascotOf(row),
    mood: live.mood,
    // The activity line carries params (conversation titles, tool targets) that `agents.live`
    // filters per principal; the views leave it to that stream.
    activity: null,
    providerId: row.provider_id,
    modelId: row.model_id,
    credentialId: row.credential_id,
    modelStatus: modelStatusOf(row, deps.catalog),
    effort: row.effort,
    fallbackModelId: row.fallback_model_id,
    fallbackAllowCrossing: row.fallback_allow_crossing === 1,
    temperature: row.temperature,
    maxOutputTokens: row.max_output_tokens,
    autoCompact: row.compact_policy,
    memoryEnabled: row.memory_enabled === 1,
    knowledgeAutoInject: row.knowledge_auto_inject === 1,
    tools: facts.grants(row.id),
    disabledSkills: facts.disabledSkills(row.id),
    permissions: permissionsOf(row),
    storage: {
      limitBytes: row.storage_limit_bytes,
      ...(deps.covered?.storage(row.id) ?? {
        outputDir: row.output_dir,
        restrictToOutputDir: row.restrict_to_output_dir === 1,
        extraDirs: deps.store.extraDirs(row.id),
      }),
      ...facts.usage(row.id),
    },
    limits: {
      taskLimit: row.task_limit,
      maxSteps: row.max_steps_per_run,
      maxRunMinutes: row.max_run_minutes,
    },
    workingCount: live.workingCount,
    contextUsage: live.contextUsage,
    counts: {
      ...facts.counts(row.id),
      skills: facts.skills(row.id),
    },
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
  return AgentSummarySchema.parse(summary);
}

export function agentOf(row: AgentRow, deps: ViewDeps): Agent {
  const summary = summaryOf(row, deps);
  const current = deps.store.version(row.id, row.instructions_version);
  return AgentSchema.parse({
    ...summary,
    instructions: current?.text ?? '',
    instructionsVersion: row.instructions_version,
    recentActivity: deps.recentActivity(row.id, AGENT_LIMITS.recentActivityMax),
  });
}

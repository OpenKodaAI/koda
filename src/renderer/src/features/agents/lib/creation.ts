import type {
  Agent,
  AgentTemplate,
  AgentToolGrant,
  KnowledgeItem,
  MascotSpec,
  ReasoningEffort,
} from '@/domain';
import { seedSkills, type NewAgentSkill } from './skills';
import { defaultStorage } from './storage';
import { roleLabel } from '@/shared/lib/role-label';

export const creationSteps = ['start', 'identity', 'brain', 'abilities', 'review'] as const;
export type CreationStep = (typeof creationSteps)[number];

export interface CreationForm {
  /** The saved template this agent started from; null for a blank agent. */
  templateId: string | null;
  name: string;
  role: string;
  description: string;
  mascot: MascotSpec;
  providerId: string;
  modelId: string;
  effort: ReasoningEffort;
  instructions: string;
  tools: AgentToolGrant[];
  /** Skills the new agent will own; library skills are on unless listed in `disabledSkills`. */
  skills: NewAgentSkill[];
  disabledSkills: string[];
  /** Files, links and connected sources, in the order they will appear on the agent. */
  knowledge: KnowledgeItem[];
}

/** Field → i18n key of the error (inside `create.errors`). */
export type StepErrors = Partial<Record<keyof CreationForm, string>>;

export const NAME_MAX = 32;

/**
 * Validates one step. `takenNames` are existing agent names (case-insensitive),
 * so two agents never share a name.
 */
export function validateStep(
  step: CreationStep,
  form: CreationForm,
  takenNames: string[] = [],
): StepErrors {
  const errors: StepErrors = {};
  if (step === 'identity') {
    const name = form.name.trim();
    if (!name) errors.name = 'nameRequired';
    else if (name.length > NAME_MAX) errors.name = 'nameLong';
    else if (takenNames.some((taken) => taken.toLowerCase() === name.toLowerCase()))
      errors.name = 'nameTaken';
    if (!form.role.trim()) errors.role = 'roleRequired';
  }
  if (step === 'brain') {
    if (!form.modelId) errors.modelId = 'modelRequired';
    if (form.instructions.trim().length < 20) errors.instructions = 'instructionsShort';
  }
  if (step === 'review') {
    for (const earlier of creationSteps.slice(0, -1)) {
      Object.assign(errors, validateStep(earlier, form, takenNames));
    }
  }
  return errors;
}

export function isStepValid(
  step: CreationStep,
  form: CreationForm,
  takenNames: string[] = [],
): boolean {
  return Object.keys(validateStep(step, form, takenNames)).length === 0;
}

/** First step with an error, used to jump back from Review. */
export function firstInvalidStep(
  form: CreationForm,
  takenNames: string[] = [],
): CreationStep | null {
  return creationSteps.slice(0, -1).find((step) => !isStepValid(step, form, takenNames)) ?? null;
}

/** Turns template skill names into the new agent's own skills. */
export type SkillSeeder = (names: string[]) => NewAgentSkill[];

/** Without a library every name becomes a blank own skill. */
const blankSeeder: SkillSeeder = (names) => seedSkills(names, [], () => '');

export function emptyForm(mascot: MascotSpec): CreationForm {
  return {
    templateId: null,
    name: '',
    role: '',
    description: '',
    mascot,
    providerId: 'anthropic',
    modelId: 'claude-sonnet-5-5',
    effort: 'medium',
    instructions: '',
    tools: [
      { integrationId: 'github', access: 'read', requiresApproval: true },
      { integrationId: 'slack', access: 'off', requiresApproval: true },
      { integrationId: 'linear', access: 'off', requiresApproval: true },
      { integrationId: 'notion', access: 'off', requiresApproval: true },
    ],
    skills: [],
    disabledSkills: [],
    knowledge: [],
  };
}

/** Instructions for a template saved without any (a short, safe starting point). */
const starterInstructions = (description: string) =>
  `# Role\n${description}\n\n# How you work\n- Ask before anything that sends, spends, deletes or publishes.\n- Lead with the outcome, then the details.`;

/**
 * Applies a saved template: identity, the mascot (with a fresh seed so the new agent is its own
 * character), and whatever it saved of the brain and tools. Library skills it names are simply
 * left on; the rest become the new agent's own skills (via `seed`).
 */
export function applyTemplate(
  form: CreationForm,
  template: AgentTemplate,
  seed: SkillSeeder = blankSeeder,
  takenNames: string[] = [],
): CreationForm {
  // A template saved from an agent often carries that agent's name: leave the name to the user then.
  const taken = takenNames.some((name) => name.toLowerCase() === template.name.toLowerCase());
  return {
    ...form,
    templateId: template.id,
    name: taken ? '' : template.name,
    role: roleLabel(template.role),
    description: template.description,
    mascot: { ...template.mascot, seed: `${template.mascot.seed}-${Date.now().toString(36)}` },
    providerId: template.providerId ?? form.providerId,
    modelId: template.modelId ?? form.modelId,
    effort: template.effort ?? form.effort,
    instructions: template.instructions ?? starterInstructions(template.description),
    tools: (template.tools ?? form.tools).map((tool) => ({ ...tool })),
    skills: seed(template.skills),
    disabledSkills: [],
  };
}

/** What `useTemplatesStore().save` takes: a template without its id. */
export type TemplateInput = Omit<AgentTemplate, 'id'>;

type TemplateSource = Pick<
  Agent,
  | 'name'
  | 'role'
  | 'description'
  | 'mascot'
  | 'providerId'
  | 'modelId'
  | 'effort'
  | 'instructions'
  | 'tools'
>;

function toTemplate(source: TemplateSource, skills: string[], now: string): TemplateInput {
  return {
    name: source.name.trim(),
    role: source.role.trim(),
    description: source.description.trim(),
    mascot: { ...source.mascot },
    skills: [...new Set(skills)],
    savedAt: now,
    providerId: source.providerId,
    modelId: source.modelId,
    effort: source.effort,
    instructions: source.instructions,
    tools: source.tools.map((tool) => ({ ...tool })),
  };
}

/** A finished creation form as a template (saved at the end of creating an agent). */
export function formToTemplate(form: CreationForm, now: string): TemplateInput {
  return toTemplate(
    form,
    form.skills.map((skill) => skill.name),
    now,
  );
}

/**
 * An existing agent as a template (the editor's "Save as template"). `ownSkills` are the names of
 * the agent's own skills; library skills need no saving because every agent gets them.
 */
export function agentToTemplate(
  agent: TemplateSource & Pick<Agent, 'skills'>,
  now: string,
  ownSkills: string[] = agent.skills.map((skill) => skill.name),
): TemplateInput {
  return toTemplate(agent, ownSkills, now);
}

/** Builds the Agent record from a finished form. */
export function formToAgent(form: CreationForm, id: string, now: string): Agent {
  return {
    id,
    name: form.name.trim(),
    role: form.role.trim(),
    description: form.description.trim(),
    mascot: form.mascot,
    mood: 'idle',
    providerId: form.providerId,
    modelId: form.modelId,
    effort: form.effort,
    instructions: form.instructions,
    memoryEnabled: true,
    memory: [],
    knowledge: form.knowledge.map((item, i) => ({ ...item, id: `${id}-k${i + 1}` })),
    tools: form.tools,
    skills: form.skills.map((skill, i) => ({
      ...skill,
      id: `${id}-s${i + 1}`,
      scope: 'agent' as const,
      agentId: id,
      source: 'custom' as const,
      updatedAt: now,
    })),
    disabledSkills: form.disabledSkills,
    routines: [],
    artifacts: [],
    storage: defaultStorage(form.name.trim() || id),
    permissions: {
      mode: 'ask',
      canSendMessages: false,
      canSpendMoney: false,
      canDeleteFiles: false,
      canPublish: false,
      audience: 'only-me',
    },
    recentActivity: [],
    // A draft has no session: unknown, not 0% (AGENTS.md rule 12).
    contextUsage: null,
    workingCount: 0,
    createdAt: now,
  };
}

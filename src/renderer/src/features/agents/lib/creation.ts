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
export type FormErrors = Partial<Record<keyof CreationForm, string>>;

export const NAME_MAX = 32;

/** The Core takes no shorter instructions (L10 §5.1); below this they are written from the description. */
const INSTRUCTIONS_MIN = 20;
const ROLE_MAX = 32;

/** The user wrote instructions of their own, so the description is not needed for them. */
export const hasInstructions = (form: CreationForm) =>
  form.instructions.trim().length >= INSTRUCTIONS_MIN;

/**
 * What is missing before the agent can be created. `takenNames` are existing agent names
 * (case-insensitive), so two agents never share a name.
 */
export function validateForm(form: CreationForm, takenNames: string[] = []): FormErrors {
  const errors: FormErrors = {};
  const name = form.name.trim();
  if (!name) errors.name = 'nameRequired';
  else if (name.length > NAME_MAX) errors.name = 'nameLong';
  else if (takenNames.some((taken) => taken.toLowerCase() === name.toLowerCase()))
    errors.name = 'nameTaken';
  if (!form.description.trim() && !hasInstructions(form)) errors.description = 'whatRequired';
  if (!form.modelId) errors.modelId = 'modelRequired';
  return errors;
}

/** Where the first thing that an agent does ends: a mark, or an "and" in the languages of the app. */
const CLAUSE_END = /[.,;:!?\n—]|\s(?:and|e|then|depois)\s/i;

/** "Reviews pull requests and explains what to fix" → "Reviews pull requests". */
export function roleFrom(description: string): string {
  const clause = (description.trim().split(CLAUSE_END)[0] ?? '').trim();
  const cut =
    clause.length <= ROLE_MAX
      ? clause
      : clause
          .slice(0, ROLE_MAX + 1)
          .replace(/\s+\S*$/, '')
          .slice(0, ROLE_MAX);
  return cut.charAt(0).toUpperCase() + cut.slice(1);
}

/** What the page writes when the user leaves it out. */
export interface Starters {
  role: string;
  instructions: (what: string) => string;
}

/** The form as it is created: a role and instructions from the description, unless they were written. */
export function completeForm(form: CreationForm, starters: Starters): CreationForm {
  const what = form.description.trim();
  const own = form.instructions.trim();
  return {
    ...form,
    role: form.role.trim() || roleFrom(what) || starters.role,
    // Too short to stand alone, but still the user's words: they come after the ones of the page.
    instructions: hasInstructions(form)
      ? form.instructions
      : [starters.instructions(what), own].filter(Boolean).join('\n\n'),
  };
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
    instructions: template.instructions ?? '',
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

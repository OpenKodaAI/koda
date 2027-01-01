import type { Agent, Skill, SkillScope } from '@/domain';

/** Longest skill name (slug) we accept. */
export const SKILL_NAME_MAX = 48;

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** "Release notes (v2)" → `release-notes-v2`. Accents are folded, everything else becomes `-`. */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SKILL_NAME_MAX)
    .replace(/-+$/, '');
}

/** Where a skill lives: the library, or one agent. */
export interface SkillPlacement {
  scope: SkillScope;
  agentId?: string;
}

/** Can an agent with `agentId` see `skill`? Library skills are visible to every agent. */
function visibleTo(skill: Skill, agentId: string | undefined): boolean {
  return skill.scope === 'global' || (agentId !== undefined && skill.agentId === agentId);
}

/**
 * Two skills clash when one agent could see both under the same name. A library name is unique
 * across everything; an agent's name only has to differ from the library and that agent's own.
 */
export function isNameTaken(
  name: string,
  skills: Skill[],
  placement: SkillPlacement,
  ignoreId?: string,
): boolean {
  return skills.some(
    (skill) =>
      skill.id !== ignoreId &&
      skill.name === name &&
      (placement.scope === 'global' || visibleTo(skill, placement.agentId)),
  );
}

export type SkillNameError = 'required' | 'format' | 'long' | 'taken';

/** Validates a skill name (slug) for a placement; `null` when it is fine. */
export function validateSkillName(
  name: string,
  skills: Skill[],
  placement: SkillPlacement,
  ignoreId?: string,
): SkillNameError | null {
  if (!name) return 'required';
  if (name.length > SKILL_NAME_MAX) return 'long';
  if (!SLUG.test(name)) return 'format';
  if (isNameTaken(name, skills, placement, ignoreId)) return 'taken';
  return null;
}

/** `base`, or `base-2`, `base-3`… — the first name free for the placement. */
export function uniqueSkillName(
  base: string,
  skills: Skill[],
  placement: SkillPlacement,
  ignoreId?: string,
): string {
  const root = slugify(base) || 'skill';
  let name = root;
  for (let n = 2; isNameTaken(name, skills, placement, ignoreId); n++) name = `${root}-${n}`;
  return name;
}

/** The fields the editor edits. */
export type SkillForm = Pick<
  Skill,
  'title' | 'name' | 'description' | 'instructions' | 'files' | 'tools' | 'scope' | 'agentId'
>;

export type SkillFormErrors = Partial<Record<'title' | 'name' | 'description' | 'agentId', string>>;

/** Field → error key (inside `skills.errors`). */
export function validateSkillForm(
  form: SkillForm,
  skills: Skill[],
  ignoreId?: string,
): SkillFormErrors {
  const errors: SkillFormErrors = {};
  if (!form.title.trim()) errors.title = 'titleRequired';
  if (form.description.trim().length < 12) errors.description = 'descriptionShort';
  if (form.scope === 'agent' && !form.agentId) errors.agentId = 'agentRequired';
  const name = validateSkillName(form.name, skills, form, ignoreId);
  if (name) errors.name = `name.${name}`;
  return errors;
}

type AgentSkills = Pick<Agent, 'id' | 'disabledSkills'>;

/** Library skills: global ones, the team's first, then built-in. */
export const librarySkills = (skills: Skill[]): Skill[] =>
  skills
    .filter((skill) => skill.scope === 'global')
    .sort((a, b) => Number(a.source === 'built-in') - Number(b.source === 'built-in'));

/** One agent's own skills. */
export const ownSkills = (skills: Skill[], agentId: string): Skill[] =>
  skills.filter((skill) => skill.scope === 'agent' && skill.agentId === agentId);

/** Is the skill on for this agent? Own skills always are; library ones unless switched off. */
export function isSkillOn(skill: Skill, agent: AgentSkills): boolean {
  if (skill.scope === 'agent') return skill.agentId === agent.id;
  return !agent.disabledSkills.includes(skill.name);
}

/** What the agent can actually load: library skills it has not switched off, then its own. */
export function effectiveSkills(agent: AgentSkills, skills: Skill[]): Skill[] {
  return [
    ...librarySkills(skills).filter((skill) => isSkillOn(skill, agent)),
    ...ownSkills(skills, agent.id),
  ];
}

/** Agents that load the skill. */
export function skillUsers<A extends AgentSkills>(skill: Skill, agents: A[]): A[] {
  return agents.filter((agent) => isSkillOn(skill, agent));
}

/** Switches a library skill on or off for an agent; returns the new `disabledSkills`. */
export function toggleSkill(disabled: string[], skillId: string, on: boolean): string[] {
  const rest = disabled.filter((id) => id !== skillId);
  return on ? rest : [...rest, skillId];
}

export type MoveResult = { ok: true; skill: Skill } | { ok: false; error: 'taken' | 'builtIn' };

/**
 * Moves a custom skill to the library or to one agent, keeping its name. Fails when the name is
 * already used where it lands (the user renames first) or when the skill is built-in.
 */
export function moveSkill(
  skill: Skill,
  placement: SkillPlacement,
  skills: Skill[],
  now: string,
): MoveResult {
  if (skill.source === 'built-in') return { ok: false, error: 'builtIn' };
  if (isNameTaken(skill.name, skills, placement, skill.id)) return { ok: false, error: 'taken' };
  const { agentId: _previous, ...rest } = skill;
  return {
    ok: true,
    skill: {
      ...rest,
      scope: placement.scope,
      ...(placement.scope === 'agent' ? { agentId: placement.agentId } : {}),
      updatedAt: now,
    },
  };
}

/**
 * A custom copy of any skill (built-in included), placed where asked. The name gets a free suffix
 * (`release-notes-rune` when copied to Rune, else `release-notes-copy`).
 */
export function copySkill(
  skill: Skill,
  placement: SkillPlacement,
  skills: Skill[],
  options: { id: string; now: string; title: string; suffix: string },
): Skill {
  const { agentId: _previous, ...rest } = skill;
  return {
    ...rest,
    id: options.id,
    title: options.title,
    name: uniqueSkillName(`${skill.name}-${options.suffix}`, skills, placement),
    scope: placement.scope,
    ...(placement.scope === 'agent' ? { agentId: placement.agentId } : {}),
    source: 'custom',
    files: skill.files.map((file) => ({ ...file })),
    tools: [...skill.tools],
    updatedAt: options.now,
  };
}

/** "release-notes" → "Release notes". */
export const titleFromName = (name: string): string => {
  const words = name.replace(/-/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export type LibraryFilter = 'all' | 'global' | 'agents' | 'built-in';
export const libraryFilters: LibraryFilter[] = ['all', 'global', 'agents', 'built-in'];

export type LibrarySection =
  | { kind: 'global'; id: 'global'; items: Skill[] }
  | { kind: 'built-in'; id: 'built-in'; items: Skill[] }
  | { kind: 'agent'; id: string; agentId: string; items: Skill[] };

const matches = (skill: Skill, query: string) => {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [skill.title, skill.name, skill.description].some((text) =>
    text.toLowerCase().includes(q),
  );
};

/**
 * The library page: "Global" (custom), one section per agent that has its own skills (in the
 * agents' order), then "Built-in". Empty sections are left out.
 */
export function librarySections(
  skills: Skill[],
  agentIds: string[],
  filter: LibraryFilter,
  query: string,
): LibrarySection[] {
  const found = skills.filter((skill) => matches(skill, query));
  const byTitle = (a: Skill, b: Skill) => a.title.localeCompare(b.title);
  const sections: LibrarySection[] = [];
  if (filter === 'all' || filter === 'global') {
    const items = found
      .filter((s) => s.scope === 'global' && s.source !== 'built-in')
      .sort(byTitle);
    if (items.length) sections.push({ kind: 'global', id: 'global', items });
  }
  if (filter === 'all' || filter === 'agents') {
    for (const agentId of agentIds) {
      const items = ownSkills(found, agentId).sort(byTitle);
      if (items.length) sections.push({ kind: 'agent', id: `agent-${agentId}`, agentId, items });
    }
  }
  if (filter === 'all' || filter === 'global' || filter === 'built-in') {
    const items = found.filter((s) => s.source === 'built-in').sort(byTitle);
    if (items.length) sections.push({ kind: 'built-in', id: 'built-in', items });
  }
  return sections;
}

/** A skill a new agent will own once it is created. */
export type NewAgentSkill = Pick<
  Skill,
  'name' | 'title' | 'description' | 'instructions' | 'files' | 'tools'
>;

/**
 * Template skill names → the new agent's own skills. Names in the library are left out (the
 * agent gets those anyway); a name another agent owns is copied from it; anything else becomes a
 * blank skill titled after its name, described by `describe(title)`.
 */
export function seedSkills(
  names: string[],
  skills: Skill[],
  describe: (title: string) => string,
): NewAgentSkill[] {
  const library = new Set(librarySkills(skills).map((skill) => skill.name));
  return [...new Set(names)]
    .filter((name) => !library.has(name))
    .map((name) => {
      const source = skills.find((skill) => skill.name === name);
      if (source) {
        const { title, description, instructions, files, tools } = source;
        return { name, title, description, instructions, files: [...files], tools: [...tools] };
      }
      const title = titleFromName(name);
      return { name, title, description: describe(title), instructions: '', files: [], tools: [] };
    });
}

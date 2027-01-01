import { describe, expect, it } from 'vitest';
import type { Skill } from '@/domain';
import {
  copySkill,
  effectiveSkills,
  isSkillOn,
  librarySections,
  moveSkill,
  seedSkills,
  skillUsers,
  slugify,
  toggleSkill,
  uniqueSkillName,
  validateSkillForm,
  validateSkillName,
} from './skills';

const NOW = '2026-12-10T12:00:00Z';

const make = (id: string, name: string, extra: Partial<Skill> = {}): Skill => ({
  id,
  name,
  title: name,
  description: `Use when ${name} is needed.`,
  instructions: '',
  files: [],
  tools: [],
  scope: 'global',
  source: 'custom',
  updatedAt: NOW,
  ...extra,
});

const skills: Skill[] = [
  make('g1', 'release-notes'),
  make('g2', 'bug-triage'),
  make('b1', 'web-research', { source: 'built-in' }),
  make('a1', 'acme-deploy', { scope: 'agent', agentId: 'rune' }),
  make('a2', 'launch-checklist', { scope: 'agent', agentId: 'nova' }),
];

const rune = { id: 'rune', disabledSkills: ['bug-triage'] };
const nova = { id: 'nova', disabledSkills: [] };

describe('slugify', () => {
  it('folds accents and joins words with dashes', () => {
    expect(slugify('Notas de versão (v2)!')).toBe('notas-de-versao-v2');
    expect(slugify('  --Hello   World--  ')).toBe('hello-world');
    expect(slugify('')).toBe('');
  });
  it('caps the length without a trailing dash', () => {
    const slug = slugify('a '.repeat(60));
    expect(slug.length).toBeLessThanOrEqual(48);
    expect(slug.endsWith('-')).toBe(false);
  });
});

describe('name validation', () => {
  it('checks presence, format and length', () => {
    expect(validateSkillName('', skills, { scope: 'global' })).toBe('required');
    expect(validateSkillName('Release Notes', skills, { scope: 'global' })).toBe('format');
    expect(validateSkillName('a--b', skills, { scope: 'global' })).toBe('format');
    expect(validateSkillName('x'.repeat(49), skills, { scope: 'global' })).toBe('long');
    expect(validateSkillName('weekly-summary', skills, { scope: 'global' })).toBeNull();
  });
  it('keeps library names unique across everything', () => {
    expect(validateSkillName('release-notes', skills, { scope: 'global' })).toBe('taken');
    // A library skill would clash with Rune's own skill of the same name.
    expect(validateSkillName('acme-deploy', skills, { scope: 'global' })).toBe('taken');
  });
  it('lets two agents own skills with the same name', () => {
    expect(
      validateSkillName('acme-deploy', skills, { scope: 'agent', agentId: 'nova' }),
    ).toBeNull();
    expect(validateSkillName('acme-deploy', skills, { scope: 'agent', agentId: 'rune' })).toBe(
      'taken',
    );
    expect(validateSkillName('release-notes', skills, { scope: 'agent', agentId: 'nova' })).toBe(
      'taken',
    );
  });
  it('ignores the skill being edited', () => {
    expect(validateSkillName('release-notes', skills, { scope: 'global' }, 'g1')).toBeNull();
  });
  it('finds a free name with a numeric suffix', () => {
    expect(uniqueSkillName('Release notes', skills, { scope: 'global' })).toBe('release-notes-2');
    expect(uniqueSkillName('fresh', skills, { scope: 'global' })).toBe('fresh');
  });
  it('validates the whole form', () => {
    const errors = validateSkillForm(
      { ...make('n', 'release-notes'), title: ' ', description: 'short', scope: 'agent' },
      skills,
    );
    expect(errors).toEqual({
      title: 'titleRequired',
      description: 'descriptionShort',
      agentId: 'agentRequired',
      name: 'name.taken',
    });
  });
});

describe('effective skills', () => {
  it('is the library minus switched-off skills, plus the agent’s own', () => {
    expect(effectiveSkills(rune, skills).map((s) => s.id)).toEqual(['g1', 'b1', 'a1']);
    expect(effectiveSkills(nova, skills).map((s) => s.id)).toEqual(['g1', 'g2', 'b1', 'a2']);
  });
  it('never includes another agent’s skills', () => {
    expect(isSkillOn(skills[3]!, nova)).toBe(false);
  });
  it('lists the agents that use a skill', () => {
    expect(skillUsers(skills[1]!, [rune, nova]).map((a) => a.id)).toEqual(['nova']);
    expect(skillUsers(skills[3]!, [rune, nova]).map((a) => a.id)).toEqual(['rune']);
  });
  it('toggles a library skill without duplicates', () => {
    expect(toggleSkill(['g2'], 'g2', true)).toEqual([]);
    expect(toggleSkill(['g2'], 'g2', false)).toEqual(['g2']);
    expect(toggleSkill([], 'g1', false)).toEqual(['g1']);
  });
});

describe('scope moves', () => {
  it('promotes an agent skill to the library', () => {
    const result = moveSkill(skills[3]!, { scope: 'global' }, skills, NOW);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.skill.scope).toBe('global');
      expect(result.skill.agentId).toBeUndefined();
    }
  });
  it('makes a library skill specific to one agent', () => {
    const result = moveSkill(skills[0]!, { scope: 'agent', agentId: 'rune' }, skills, NOW);
    expect(result.ok && result.skill.agentId).toBe('rune');
  });
  it('refuses a move into a name clash, and built-in skills', () => {
    const clash = [...skills, make('a3', 'acme-deploy', { scope: 'agent', agentId: 'nova' })];
    expect(moveSkill(clash[5]!, { scope: 'global' }, clash, NOW)).toEqual({
      ok: false,
      error: 'taken',
    });
    expect(moveSkill(skills[2]!, { scope: 'global' }, skills, NOW)).toEqual({
      ok: false,
      error: 'builtIn',
    });
  });
  it('copies a library skill to an agent as a custom skill with a free name', () => {
    const copy = copySkill(skills[2]!, { scope: 'agent', agentId: 'rune' }, skills, {
      id: 'c1',
      now: NOW,
      title: 'Web research',
      suffix: 'rune',
    });
    expect(copy).toMatchObject({
      id: 'c1',
      name: 'web-research-rune',
      scope: 'agent',
      agentId: 'rune',
      source: 'custom',
    });
  });
});

describe('library sections and seeding', () => {
  it('groups global, per agent (in agent order), then built-in', () => {
    const sections = librarySections(skills, ['nova', 'rune'], 'all', '');
    expect(sections.map((s) => s.id)).toEqual(['global', 'agent-nova', 'agent-rune', 'built-in']);
    expect(librarySections(skills, ['nova', 'rune'], 'built-in', '').map((s) => s.id)).toEqual([
      'built-in',
    ]);
    expect(librarySections(skills, ['nova', 'rune'], 'all', 'deploy').map((s) => s.id)).toEqual([
      'agent-rune',
    ]);
  });
  it('seeds own skills from template names, skipping the library', () => {
    const seeded = seedSkills(['release-notes', 'acme-deploy', 'sql-report'], skills, (t) => t);
    expect(seeded.map((s) => s.name)).toEqual(['acme-deploy', 'sql-report']);
    expect(seeded[1]).toMatchObject({ title: 'Sql report', description: 'Sql report' });
  });
});

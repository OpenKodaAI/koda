import { useMemo, useState } from 'react';
import type { Skill } from '@/domain';
import {
  slugify,
  validateSkillForm,
  type SkillForm,
  type SkillFormErrors,
  type SkillPlacement,
} from '../lib/skills';

const emptyForm = (placement: SkillPlacement): SkillForm => ({
  title: '',
  name: '',
  description: '',
  instructions: '',
  files: [],
  tools: [],
  scope: placement.scope,
  ...(placement.scope === 'agent' && placement.agentId ? { agentId: placement.agentId } : {}),
});

export const formOf = (skill: Skill): SkillForm => ({
  title: skill.title,
  name: skill.name,
  description: skill.description,
  instructions: skill.instructions,
  files: skill.files,
  tools: skill.tools,
  scope: skill.scope,
  ...(skill.agentId ? { agentId: skill.agentId } : {}),
});

/**
 * Editor state for one skill. The name follows the title (as a slug) until someone edits the
 * name itself; errors show once the user tried to save.
 */
export function useSkillForm(skill: Skill | undefined, placement: SkillPlacement, all: Skill[]) {
  const [initial] = useState(() => (skill ? formOf(skill) : emptyForm(placement)));
  const [form, setForm] = useState(initial);
  const [nameEdited, setNameEdited] = useState(skill !== undefined);
  const [submitted, setSubmitted] = useState(false);

  const errors: SkillFormErrors = useMemo(
    () => validateSkillForm(form, all, skill?.id),
    [form, all, skill?.id],
  );
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);

  const change = (patch: Partial<SkillForm>) => setForm((current) => ({ ...current, ...patch }));
  const setTitle = (title: string) =>
    setForm((current) => ({ ...current, title, ...(nameEdited ? {} : { name: slugify(title) }) }));
  const setName = (name: string) => {
    setNameEdited(true);
    change({ name: name.toLowerCase().replace(/\s+/g, '-') });
  };
  const setPlacement = (next: SkillPlacement) =>
    setForm((current) => {
      const { agentId: _previous, ...rest } = current;
      return {
        ...rest,
        scope: next.scope,
        ...(next.scope === 'agent' && next.agentId ? { agentId: next.agentId } : {}),
      };
    });

  return {
    form,
    change,
    setTitle,
    setName,
    setPlacement,
    dirty,
    errors: submitted ? errors : {},
    valid: Object.keys(errors).length === 0,
    submit: () => setSubmitted(true),
  };
}

export type SkillFormState = ReturnType<typeof useSkillForm>;

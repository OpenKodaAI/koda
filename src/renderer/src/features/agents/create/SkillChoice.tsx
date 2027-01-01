import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Fold, IconButton } from '@/design-system/primitives';
import type { CreationForm } from '../lib/creation';
import { librarySkills, toggleSkill } from '../lib/skills';
import { AgentSkillRow } from '../sections/AgentSkillRow';
import { useSkillLibrary } from '../skills/use-skill-library';

export interface SkillChoiceProps {
  form: CreationForm;
  onChange: (changes: Partial<CreationForm>) => void;
}

/** A new agent starts with the whole library: the line says how many, and opens to turn some off. */
export function SkillChoice({ form, onChange }: SkillChoiceProps) {
  const { t } = useTranslation('agents');
  const library = librarySkills(useSkillLibrary().skills);
  const on = library.filter((skill) => !form.disabledSkills.includes(skill.name)).length;
  return (
    <Fold title={t('sections.skills')} value={form.skills.length + on || t('create.none')}>
      <ul className="flex flex-col">
        {form.skills.map((skill) => (
          <AgentSkillRow
            key={skill.name}
            skill={skill}
            trailing={
              <IconButton
                size="sm"
                label={t('skills.removeOwn', { title: skill.title })}
                onClick={() =>
                  onChange({ skills: form.skills.filter((item) => item.name !== skill.name) })
                }
              >
                <X strokeWidth={1.75} />
              </IconButton>
            }
          />
        ))}
        {library.map((skill) => (
          <AgentSkillRow
            key={skill.id}
            skill={skill}
            enabled={!form.disabledSkills.includes(skill.name)}
            switchLabel={skill.title}
            onEnabledChange={(enabled) =>
              onChange({ disabledSkills: toggleSkill(form.disabledSkills, skill.name, enabled) })
            }
          />
        ))}
      </ul>
    </Fold>
  );
}

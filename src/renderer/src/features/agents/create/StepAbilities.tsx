import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';
import type { CreationForm } from '../lib/creation';
import { librarySkills, toggleSkill } from '../lib/skills';
import { AgentSkillRow } from '../sections/AgentSkillRow';
import { useSkillLibrary } from '../skills/use-skill-library';
import { KnowledgeBlock } from '../common/KnowledgeBlock';
import { ToolGrantRow } from '../common/ToolGrantRow';
import { StepHeading } from './StepHeading';

export interface StepAbilitiesProps {
  form: CreationForm;
  onChange: (changes: Partial<CreationForm>) => void;
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">{title}</h3>
      {children}
    </section>
  );
}

export function StepAbilities({ form, onChange }: StepAbilitiesProps) {
  const { t } = useTranslation('agents');
  const library = librarySkills(useSkillLibrary().skills);
  const reduced = useReducedMotion();

  return (
    <div>
      <StepHeading title={t('create.abilities.title')} />
      <div className="flex flex-col gap-8">
        <Group title={t('sections.tools')}>
          <div className="divide-y divide-line rounded-lg border border-line bg-surface">
            {form.tools.map((grant, index) => (
              <ToolGrantRow
                key={grant.integrationId}
                grant={grant}
                onChange={(next) =>
                  onChange({ tools: form.tools.map((item, i) => (i === index ? next : item)) })
                }
              />
            ))}
          </div>
        </Group>

        <Group title={t('sections.skills')}>
          <p className="-mt-1 text-xs text-fg-muted">{t('skills.createHint')}</p>
          <ul
            className={cn(
              'divide-y divide-line rounded-lg border border-line bg-surface',
              // Skills arriving later (e.g. from a template) fade in instead of popping.
              !reduced && '[&>li]:animate-fade-in',
            )}
          >
            {form.skills.map((skill) => (
              <AgentSkillRow
                key={skill.name}
                skill={skill}
                trailing={
                  <IconButton
                    size="sm"
                    variant="ghost"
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
                onEnabledChange={(on) =>
                  onChange({ disabledSkills: toggleSkill(form.disabledSkills, skill.name, on) })
                }
              />
            ))}
          </ul>
        </Group>

        <Group title={t('sections.knowledge')}>
          <p className="-mt-1 text-xs text-fg-muted">{t('knowledge.createHint')}</p>
          <KnowledgeBlock
            size="sm"
            items={form.knowledge}
            wizardModelId={form.modelId}
            onChange={(knowledge) => onChange({ knowledge })}
          />
        </Group>
      </div>
    </div>
  );
}

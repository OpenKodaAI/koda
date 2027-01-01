import { useTranslation } from 'react-i18next';
import type { Skill } from '@/domain';
import { Stat, Timestamp } from '@/design-system/primitives';
import { librarySkills } from '../lib/skills';
import { useSkillsStore } from '../store/skills-store';

export interface SkillsSidePanelProps {
  skills: Skill[];
}

const steps = ['read', 'load', 'follow'] as const;

/** Right panel on the library: how many skills there are, how agents use them, recent edits. */
export function SkillsSidePanel({ skills }: SkillsSidePanelProps) {
  const { t } = useTranslation('agents');
  const openSkill = useSkillsStore((state) => state.openSkill);
  const library = librarySkills(skills);
  const own = skills.filter((skill) => skill.scope === 'agent');
  const owners = new Set(own.map((skill) => skill.agentId)).size;
  const recent = skills
    .filter((skill) => skill.source === 'custom')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 5);

  return (
    <div className="flex flex-col gap-6 p-4 text-sm">
      <div className="grid grid-cols-2 gap-3">
        <Stat
          label={t('skills.panel.library')}
          value={library.length}
          hint={t('skills.panel.builtIn', {
            count: library.filter((skill) => skill.source === 'built-in').length,
          })}
        />
        <Stat
          label={t('skills.panel.agentSkills')}
          value={own.length}
          hint={t('skills.panel.acrossAgents', { count: owners })}
        />
      </div>

      <section className="flex flex-col gap-2">
        <h2 className="text-2xs font-medium text-fg-muted">{t('skills.panel.howTitle')}</h2>
        <ol className="flex flex-col gap-2">
          {steps.map((step, index) => (
            <li key={step} className="flex gap-2.5">
              <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-hover text-2xs font-medium text-fg-secondary tabular">
                {index + 1}
              </span>
              <span className="text-fg-secondary">{t(`skills.panel.how.${step}`)}</span>
            </li>
          ))}
        </ol>
      </section>

      <section className="flex flex-col gap-1">
        <h2 className="text-2xs font-medium text-fg-muted">{t('skills.panel.recent')}</h2>
        <ul className="-mx-2 flex flex-col">
          {recent.map((skill) => (
            <li key={skill.id}>
              <button
                type="button"
                onClick={() => openSkill(skill.id)}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="min-w-0 flex-1 truncate">{skill.title}</span>
                <Timestamp date={skill.updatedAt} className="shrink-0 text-xs text-fg-muted" />
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

import { Plus } from 'lucide-react';
import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import type { AgentTemplate } from '@/domain';
import { Mascot, randomMascot } from '@/design-system/mascots';
import { listItem, stagger, useVariants } from '@/design-system/motion';
import { roleLabel } from '@/shared/lib/role-label';
import { useAgentList } from '../store/use-agents';
import { useTemplates } from '../store/use-templates';
import { useSkillSeeder } from './use-skill-seeder';
import { applyTemplate, emptyForm, type CreationForm } from '../lib/creation';
import { StartTile } from './StartTile';
import { StepHeading } from './StepHeading';

export interface StepStartProps {
  form: CreationForm;
  onReplace: (form: CreationForm) => void;
  /** A saved template was applied. */
  onApplyTemplate: () => void;
}

const list = stagger({ step: 0.03 });

/** Where the new agent starts: blank, or from one of the user's templates. One choice, one grid. */
export function StepStart({ form, onReplace, onApplyTemplate }: StepStartProps) {
  const { t } = useTranslation('agents');
  const agents = useAgentList();
  const templates = useTemplates();
  const seed = useSkillSeeder();
  const parent = useVariants(list);
  const item = useVariants(listItem);
  const blank = form.templateId === null;

  const pick = (template: AgentTemplate) => {
    const names = (agents.data ?? []).map((agent) => agent.name);
    onReplace(applyTemplate(form, template, seed, names));
    onApplyTemplate();
  };

  return (
    <div>
      <StepHeading title={t('create.start.title')} />
      <motion.ul
        className="grid grid-cols-[repeat(auto-fill,minmax(min(10rem,100%),1fr))] gap-2"
        variants={parent}
        initial="hidden"
        animate="visible"
      >
        <motion.li variants={item}>
          <StartTile
            figure={
              <span className="flex size-16 items-center justify-center rounded-full border-2 border-dashed border-line-strong text-fg-muted">
                <Plus aria-hidden strokeWidth={1.75} className="size-6" />
              </span>
            }
            title={t('create.start.blank')}
            hint={t('create.start.blankHint')}
            selected={blank}
            onClick={() => {
              if (!blank) onReplace(emptyForm(randomMascot(`new-${Date.now()}`)));
            }}
          />
        </motion.li>
        {(templates.status === 'ready' ? templates.data : []).map((template) => (
          <motion.li key={template.id} variants={item}>
            <StartTile
              figure={<Mascot spec={template.mascot} size={72} animated={false} />}
              title={template.name}
              hint={roleLabel(template.role)}
              selected={form.templateId === template.id}
              onClick={() => pick(template)}
            />
          </motion.li>
        ))}
      </motion.ul>
      {templates.status === 'ready' && templates.data.length === 0 ? (
        <p className="mt-4 text-xs text-fg-muted">{t('create.start.noTemplates')}</p>
      ) : null}
    </div>
  );
}

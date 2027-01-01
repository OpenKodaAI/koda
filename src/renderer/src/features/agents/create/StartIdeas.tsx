import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import type { AgentTemplate } from '@/domain';
import { Mascot } from '@/design-system/mascots';
import { fade, useVariants } from '@/design-system/motion';
import { useTemplates } from '../store/use-templates';

const ideas = ['review', 'triage', 'write', 'research'] as const;
/** Templates of the user come first; ideas fill the row up to this many. */
const ROW = 6;

const chip =
  'flex h-9 items-center gap-2 rounded-full bg-control px-3.5 text-sm text-fg-secondary transition-colors duration-(--duration-fast) hover:bg-control-hover hover:text-fg';

export interface StartIdeasProps {
  onTemplate: (template: AgentTemplate) => void;
  onIdea: (what: string) => void;
}

/** For a page that is still empty: the user's templates, then a few things that an agent can do. */
export function StartIdeas({ onTemplate, onIdea }: StartIdeasProps) {
  const { t } = useTranslation('agents');
  const variants = useVariants(fade);
  const templates = useTemplates();
  const saved = (templates.data ?? []).slice(0, ROW);
  return (
    <motion.ul
      aria-label={t('create.ideas.label')}
      className="-mt-4 flex flex-wrap justify-center gap-2"
      variants={variants}
      initial="hidden"
      animate="visible"
      exit="exit"
    >
      {saved.map((template) => (
        <li key={template.id}>
          <button type="button" className={`${chip} pl-1.5`} onClick={() => onTemplate(template)}>
            <Mascot spec={template.mascot} size={26} animated={false} />
            {template.name}
          </button>
        </li>
      ))}
      {ideas.slice(0, ROW - saved.length).map((idea) => (
        <li key={idea}>
          <button
            type="button"
            className={chip}
            onClick={() => onIdea(t(`create.ideas.${idea}.what`))}
          >
            {t(`create.ideas.${idea}.label`)}
          </button>
        </li>
      ))}
    </motion.ul>
  );
}

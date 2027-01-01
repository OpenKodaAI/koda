import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import type { Agent } from '@/domain';
import { AgentAvatar } from '@/design-system/mascots';
import { scaleIn, useVariants } from '@/design-system/motion';
import { Kbd } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { roleLabel } from '@/shared/lib/role-label';

export interface MentionMenuProps {
  id: string;
  agents: Agent[];
  activeIndex: number;
  /** Above the field (comment box at the bottom) or below it. */
  placement: 'above' | 'below';
  onHover: (index: number) => void;
  onChoose: (agent: Agent) => void;
}

/** Small list of agents for `@` mentions: avatar, name, role. */
export function MentionMenu({
  id,
  agents,
  activeIndex,
  placement,
  onHover,
  onChoose,
}: MentionMenuProps) {
  const { t } = useTranslation('tasks');
  const variants = useVariants(scaleIn);
  return (
    <motion.div
      variants={variants}
      initial="hidden"
      animate="visible"
      className={cn(
        'absolute left-0 z-30 w-72 overflow-hidden rounded-lg bg-overlay p-1 shadow-md',
        placement === 'above'
          ? 'bottom-full mb-1.5 origin-bottom-left'
          : 'top-full mt-1.5 origin-top-left',
      )}
    >
      <div id={id} role="listbox" aria-label={t('mentions.menu')}>
        {agents.map((agent, index) => (
          <div
            key={agent.id}
            id={`${id}-${index}`}
            role="option"
            aria-selected={index === activeIndex}
            tabIndex={-1}
            onMouseMove={() => onHover(index)}
            onMouseDown={(event) => {
              // Keep focus (and the caret) in the field.
              event.preventDefault();
              onChoose(agent);
            }}
            className={cn(
              'flex h-control-md cursor-default items-center gap-2 rounded-sm px-2 text-sm',
              index === activeIndex && 'bg-hover',
            )}
          >
            <AgentAvatar agent={agent} size="sm" showStatus={false} animated={false} label={null} />
            <span className="shrink-0 font-medium text-fg">{agent.name}</span>
            <span className="min-w-0 truncate text-xs text-fg-muted">{roleLabel(agent.role)}</span>
          </div>
        ))}
      </div>
      <div className="mt-1 flex h-6 items-center gap-3 border-t border-line px-2 pt-1 text-2xs text-fg-muted">
        <span className="flex items-center gap-1">
          <Kbd keys={['enter']} /> {t('mentions.pick')}
        </span>
        <span className="flex items-center gap-1">
          <Kbd keys={['esc']} /> {t('mentions.dismiss')}
        </span>
      </div>
    </motion.div>
  );
}

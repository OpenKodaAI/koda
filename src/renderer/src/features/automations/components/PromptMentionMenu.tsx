import { motion } from 'motion/react';
import { useEffect, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { AgentAvatar } from '@/design-system/mascots';
import { conceptIcons, ICON_STROKE } from '@/design-system/icons';
import { scaleIn, useVariants } from '@/design-system/motion';
import { Kbd } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { roleLabel } from '@/shared/lib/role-label';
import type { MentionOption } from './use-prompt-mentions';

export interface PromptMentionMenuProps {
  id: string;
  options: MentionOption[];
  activeIndex: number;
  /** Position inside the field, under (or above) the line being typed. */
  position: { top: number; left: number; above: boolean; listMax: number };
  onHover: (index: number) => void;
  onChoose: (option: MentionOption) => void;
  ref?: Ref<HTMLDivElement>;
}

const SkillIcon = conceptIcons.skill;

/** The `@` list: agents (avatar, name, role) and skills (icon, slug, title), in two groups. */
export function PromptMentionMenu({
  id,
  options,
  activeIndex,
  position,
  onHover,
  onChoose,
  ref,
}: PromptMentionMenuProps) {
  const { t } = useTranslation('automations');
  const variants = useVariants(scaleIn);
  useEffect(() => {
    document.getElementById(`${id}-${activeIndex}`)?.scrollIntoView({ block: 'nearest' });
  }, [id, activeIndex]);
  const groups = (['agent', 'skill'] as const)
    .map((kind) => ({
      kind,
      items: options
        .map((option, index) => ({ option, index }))
        .filter(({ option }) => option.kind === kind),
    }))
    .filter((group) => group.items.length > 0);

  return (
    <motion.div
      ref={ref}
      variants={variants}
      initial="hidden"
      animate="visible"
      style={{ top: position.top, left: position.left }}
      className={cn(
        'absolute z-30 w-72 overflow-hidden rounded-lg bg-overlay p-1 shadow-md',
        position.above ? 'origin-bottom-left -translate-y-full' : 'origin-top-left',
      )}
    >
      <div
        id={id}
        role="listbox"
        aria-label={t('mentions.menu')}
        style={{ maxHeight: position.listMax }}
        className="overflow-y-auto"
      >
        {groups.map((group) => (
          <div key={group.kind} role="group" aria-labelledby={`${id}-${group.kind}`}>
            <div
              id={`${id}-${group.kind}`}
              className="flex h-7 items-center px-2 text-xs font-medium text-fg-muted"
            >
              {t(group.kind === 'agent' ? 'mentions.agents' : 'mentions.skills')}
            </div>
            {group.items.map(({ option, index }) => (
              <div
                key={`${option.kind}-${option.id}`}
                id={`${id}-${index}`}
                role="option"
                aria-selected={index === activeIndex}
                tabIndex={-1}
                onMouseMove={() => onHover(index)}
                onMouseDown={(event) => {
                  // Keep focus (and the caret) in the field.
                  event.preventDefault();
                  onChoose(option);
                }}
                className={cn(
                  'flex h-control-md cursor-default items-center gap-2 rounded-sm px-2 text-sm',
                  index === activeIndex && 'bg-hover',
                )}
              >
                {option.kind === 'agent' ? (
                  <>
                    <AgentAvatar
                      agent={option.agent}
                      size="sm"
                      showStatus={false}
                      animated={false}
                      label={null}
                    />
                    <span className="shrink-0 font-medium text-fg">{option.name}</span>
                    <span className="min-w-0 truncate text-xs text-fg-muted">
                      {roleLabel(option.agent.role)}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="flex size-5 shrink-0 items-center justify-center rounded-sm bg-ai-soft text-ai">
                      <SkillIcon strokeWidth={ICON_STROKE} className="size-3.5" aria-hidden />
                    </span>
                    <span className="shrink-0 font-medium text-fg">{option.name}</span>
                    <span className="min-w-0 truncate text-xs text-fg-muted">
                      {option.skill.title}
                    </span>
                  </>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="mt-1 flex h-6 items-center gap-3 border-t border-line px-2 pt-1 text-2xs text-fg-muted">
        <span className="flex items-center gap-1">
          <Kbd keys={['up']} />
          <Kbd keys={['down']} /> {t('mentions.move')}
        </span>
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

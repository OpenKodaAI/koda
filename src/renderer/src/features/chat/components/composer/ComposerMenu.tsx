import { useLayoutEffect } from 'react';
import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { scaleIn, useVariants } from '@/design-system/motion';
import { Kbd } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import type { ComposerMenuEntry } from './use-composer-menu';

export interface ComposerMenuProps {
  id: string;
  kind: 'mention' | 'command';
  entries: ComposerMenuEntry[];
  activeIndex: number;
  onHover: (index: number) => void;
  onChoose: (entry: ComposerMenuEntry) => void;
}

const hints: { keys: string[]; label: string }[] = [
  { keys: ['up', 'down'], label: 'menu.hintNavigate' },
  { keys: ['enter'], label: 'menu.hintSelect' },
  { keys: ['esc'], label: 'menu.hintDismiss' },
];

/** Filterable list anchored above the composer for @ mentions and / commands. */
export function ComposerMenu({
  id,
  kind,
  entries,
  activeIndex,
  onHover,
  onChoose,
}: ComposerMenuProps) {
  const { t } = useTranslation('chat');
  const variants = useVariants(scaleIn);
  useLayoutEffect(() => {
    document.getElementById(`${id}-${activeIndex}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [id, activeIndex]);

  return (
    <motion.div
      variants={variants}
      initial="hidden"
      animate="visible"
      exit="exit"
      className="absolute bottom-full left-0 z-30 mb-2 w-full max-w-md origin-bottom-left overflow-hidden rounded-xl bg-overlay p-1 shadow-md"
    >
      <div
        id={id}
        role="listbox"
        aria-label={kind === 'command' ? t('menu.commands') : t('menu.mention')}
        className="max-h-72 overflow-y-auto"
      >
        {entries.map((entry, index) => {
          const header = entries[index - 1]?.group !== entry.group ? entry.group : null;
          return (
            <div key={entry.id}>
              {header ? (
                <div className="px-2 pt-1.5 pb-1 text-2xs font-medium text-fg-muted">{header}</div>
              ) : null}
              <div
                id={`${id}-${index}`}
                role="option"
                aria-selected={index === activeIndex}
                tabIndex={-1}
                onMouseMove={() => onHover(index)}
                onMouseDown={(event) => {
                  event.preventDefault();
                  onChoose(entry);
                }}
                className={cn(
                  'flex h-row cursor-default items-center gap-2.5 rounded-md px-2 text-sm',
                  index === activeIndex && 'bg-hover',
                )}
              >
                <span className="flex h-6 min-w-5 shrink-0 items-center justify-center">
                  {entry.icon}
                </span>
                <span
                  className={cn(
                    'shrink-0 font-medium text-fg',
                    kind === 'command' && 'font-mono text-xs',
                  )}
                >
                  {entry.label}
                </span>
                {entry.description ? (
                  <span className="min-w-0 truncate text-xs text-fg-muted">
                    {entry.description}
                  </span>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-1 flex h-7 items-center gap-4 border-t border-line px-2 text-xs text-fg-muted">
        {hints.map((hint) => (
          <span key={hint.label} className="flex items-center gap-1.5">
            <Kbd keys={hint.keys} />
            {t(hint.label)}
          </span>
        ))}
      </div>
    </motion.div>
  );
}

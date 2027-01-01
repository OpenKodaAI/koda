import { X } from 'lucide-react';
import { motion } from 'motion/react';
import type { DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { StatusGlyph } from '@/design-system/primitives';
import { duration, ease } from '@/design-system/tokens';
import type { WorkspaceTab } from '@/shared/layout';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';
import { tabFallback } from './tab-title';

export interface TabItemProps {
  tab: WorkspaceTab;
  active: boolean;
  closable: boolean;
  dragging: boolean;
  onSelect: () => void;
  onClose: () => void;
  onDragStart: (event: DragEvent<HTMLDivElement>) => void;
  onDragOver: (event: DragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
}

/** One title-bar tab: icon (or state glyph), title, close on hover. Drag to reorder. */
export function TabItem({
  tab,
  active,
  closable,
  dragging,
  onSelect,
  onClose,
  onDragStart,
  onDragOver,
  onDragEnd,
}: TabItemProps) {
  const { t } = useTranslation(['sidebar', 'common']);
  const reduced = useReducedMotion();
  const fallback = tabFallback(tab.path);
  const FallbackIcon = fallback.icon;
  const title =
    tab.title ||
    (fallback.navKey ? t(`common:nav.${fallback.navKey}`) : t('sidebar:shell.untitled'));

  return (
    <motion.div
      layout={reduced ? false : 'position'}
      initial={reduced ? false : { opacity: 0, scale: 0.96 }}
      animate={{ opacity: dragging ? 0.5 : 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.96, transition: { duration: duration.fast } }}
      transition={{ duration: duration.base, ease: ease.out }}
      draggable
      onDragStartCapture={onDragStart}
      onDragOverCapture={onDragOver}
      onDragEndCapture={onDragEnd}
      role="presentation"
      className={cn(
        'group/tab relative flex h-8 w-44 min-w-24 shrink items-center rounded-md no-drag',
        'transition-colors duration-(--duration-fast) ease-out',
        active ? 'bg-active text-fg' : 'text-fg-muted hover:bg-hover hover:text-fg-secondary',
      )}
    >
      <button
        type="button"
        role="tab"
        aria-selected={active}
        title={title}
        onClick={onSelect}
        onAuxClick={(event) => {
          if (event.button === 1 && closable) onClose();
        }}
        onMouseDown={(event) => event.button === 1 && event.preventDefault()}
        className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-md pr-7 pl-2.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex size-4 shrink-0 items-center justify-center [&_svg]:size-4">
          {tab.state ? (
            <StatusGlyph
              status={tab.state}
              size={14}
              label={t(`sidebar:shell.state.${tab.state}`)}
            />
          ) : (
            (tab.icon ?? <FallbackIcon strokeWidth={1.75} />)
          )}
        </span>
        <span className="min-w-0 truncate">{title}</span>
      </button>
      {closable ? (
        <button
          type="button"
          aria-label={t('sidebar:shell.closeTab')}
          onClick={onClose}
          className={cn(
            'absolute right-1 flex size-5 items-center justify-center rounded-sm text-fg-muted outline-none',
            'opacity-0 transition-[opacity,background-color] duration-(--duration-fast)',
            'group-hover/tab:opacity-100 hover:bg-hover hover:text-fg focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring',
          )}
        >
          <X strokeWidth={1.75} className="size-3.5" />
        </button>
      ) : null}
    </motion.div>
  );
}

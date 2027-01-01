import { AnimatePresence, motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { AgentAvatar } from '@/design-system/mascots';
import { fade, useVariants } from '@/design-system/motion';
import { ScrollArea, Timestamp } from '@/design-system/primitives';
import type { Agent } from '@/domain';
import { cn } from '@/shared/lib/cn';
import type { InboxEntry } from '../lib/inbox-view';
import { ItemCount } from './ItemCount';
import { KindGlyph } from './KindGlyph';
import { PreviewAction } from './PreviewAction';
import { RowActions } from './RowActions';
import { roleLabel } from '@/shared/lib/role-label';

export interface InboxPreviewProps {
  item: InboxEntry;
  agent?: Agent;
  onToggleRead: () => void;
  onSnooze: () => void;
  onOpen: () => void;
  /** Narrow layout for the right panel. */
  compact?: boolean;
}

/** Right pane: the item's content with its action inline. Cross-fades between items. */
export function InboxPreview({
  item,
  agent,
  onToggleRead,
  onSnooze,
  onOpen,
  compact = false,
}: InboxPreviewProps) {
  const { t } = useTranslation('inbox');
  const variants = useVariants(fade);
  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-line px-4">
        <span className="flex min-w-0 items-center gap-2 text-xs text-fg-muted">
          <KindGlyph kind={item.kind} size="sm" />
          <span className="font-medium text-fg-secondary">{t(`kinds.${item.kind}`)}</span>
          {item.source ? <span className="truncate">· {item.source}</span> : null}
          <ItemCount count={item.count} />
        </span>
        <RowActions item={item} onToggleRead={onToggleRead} onSnooze={onSnooze} onOpen={onOpen} />
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <AnimatePresence mode="wait" initial={false}>
          <motion.article
            key={item.id}
            variants={variants}
            initial="hidden"
            animate="visible"
            exit="exit"
            className={cn(
              'mx-auto flex w-full max-w-[680px] flex-col',
              compact ? 'gap-4 px-4 py-5' : 'gap-5 px-8 py-7',
            )}
          >
            <header className="flex flex-col gap-3">
              <h2
                className={cn('font-medium text-balance text-fg', compact ? 'text-lg' : 'text-xl')}
              >
                {item.title}
              </h2>
              <div className="flex items-center gap-3 text-sm">
                {agent ? <AgentAvatar agent={agent} size="lg" /> : null}
                <span className="flex min-w-0 flex-col">
                  <span className="font-medium text-fg">{agent?.name ?? t('system')}</span>
                  <span className="text-xs text-fg-muted">
                    {agent ? roleLabel(agent.role) : null}
                    {agent ? ' · ' : ''}
                    <Timestamp date={item.at} />
                  </span>
                </span>
              </div>
            </header>
            {item.body ? <p className="text-base text-fg-secondary">{item.body}</p> : null}
            <PreviewAction item={item} onOpen={onOpen} />
          </motion.article>
        </AnimatePresence>
      </ScrollArea>
    </div>
  );
}

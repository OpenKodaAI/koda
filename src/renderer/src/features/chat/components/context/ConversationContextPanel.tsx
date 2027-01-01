import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Skeleton } from '@/design-system/primitives';
import type { AutoCompactSetting } from '@/domain';
import { compactConversation, updateAutoCompact } from '../../store/chat-commands';
import { useChat } from '../chat-context';
import { cn } from '@/shared/lib/cn';
import { ClearConversationDialog } from './ClearConversationDialog';
import { LastSummary } from './SummaryLink';
import { ContextModelLine } from './ContextModelLine';
import { ContextControls } from './ContextControls';
import { ContextSource } from './ContextSource';
import { ContextUsagePanel } from './ContextUsagePanel';
import { hasUsage, useConversationContext } from './use-conversation-context';

export interface ConversationContextPanelProps {
  heading?: boolean;
  /** `summary` is the side-panel form: folded list, no controls (they live in the composer). */
  variant?: 'full' | 'summary';
  className?: string;
  /** Asks the host to confirm clearing (e.g. after closing a popover); otherwise a dialog opens here. */
  onRequestClear?: () => void;
}

/** `ContextUsagePanel` wired to the open conversation: live usage, compaction and clearing. */
export function ConversationContextPanel({
  heading,
  variant = 'full',
  className,
  onRequestClear,
}: ConversationContextPanelProps) {
  const { t } = useTranslation('chat');
  const { conversation, readOnly } = useChat();
  const { data: usage, status, refetch } = useConversationContext();
  const [confirmClear, setConfirmClear] = useState(false);
  const [sending, setSending] = useState(false);
  if (!usage) {
    if (status === 'loading') return <Skeleton className="h-4 w-16" />;
    if (status === 'error')
      return (
        <Button variant="ghost" size="sm" onClick={() => void refetch()}>
          {t('context.retry')}
        </Button>
      );
    return <p className="text-xs text-fg-muted">{t('context.unavailable')}</p>;
  }
  const compact = async () => {
    if (sending || !usage.canCompact || usage.compacting || usage.pendingCompaction) return;
    setSending(true);
    try {
      if (await compactConversation(conversation.id)) await refetch();
    } finally {
      setSending(false);
    }
  };
  const dropped = usage.dropped?.reduce((n, row) => n + row.count, 0) ?? 0;
  const managed = !!usage.managedBy || usage.source === 'runtime';
  const actions = variant === 'full' && !readOnly;
  const clear = onRequestClear ?? (() => setConfirmClear(true));
  const canCompact = usage.canCompact && !sending && !usage.compacting && !usage.pendingCompaction;
  const onCompact = actions && (!managed || usage.canCompact) ? () => void compact() : undefined;
  return (
    <>
      <div className={cn('flex flex-col gap-3', className)}>
        {heading === false ? <ContextModelLine runtime={!usage.managedBy} /> : null}
        <div className="flex flex-col gap-1 text-xs text-fg-muted empty:hidden" role="status">
          <ContextSource usage={usage} summary={variant === 'summary'} />
          {dropped > 0 ? (
            <span className="text-warning">{t('context.dropped', { count: dropped })}</span>
          ) : null}
          {usage.compacting || sending ? <span>{t('context.compacting')}</span> : null}
        </div>
        {hasUsage(usage) ? (
          <ContextUsagePanel
            usage={usage}
            heading={heading}
            variant={variant}
            pendingCompaction={usage.pendingCompaction && !usage.compacting}
            canCompact={canCompact}
            onAutoCompactChange={
              actions && !managed
                ? (value: AutoCompactSetting) =>
                    void updateAutoCompact(conversation.id, value).then(
                      (saved) => saved && refetch(),
                    )
                : undefined
            }
            onCompact={onCompact}
            onClear={actions ? clear : undefined}
          />
        ) : actions ? (
          <ContextControls
            usage={usage}
            canCompact={canCompact}
            onCompact={usage.canCompact ? onCompact : undefined}
            onClear={clear}
          />
        ) : null}
        {usage.lastCompaction && variant === 'full' ? (
          <LastSummary conversationId={conversation.id} compactionId={usage.lastCompaction.id} />
        ) : null}
        {heading === false ? null : (
          <ContextModelLine runtime={!usage.managedBy} className="border-t border-line pt-3" />
        )}
      </div>
      {onRequestClear ? null : (
        <ClearConversationDialog open={confirmClear} onOpenChange={setConfirmClear} />
      )}
    </>
  );
}

import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshCw } from 'lucide-react';
import { IconButton, Popover, Skeleton } from '@/design-system/primitives';
import { formatTokenCount, summarizeContext } from '../../lib/context-usage';
import { ClearConversationDialog } from './ClearConversationDialog';
import { ContextTrigger } from './ContextTrigger';
import { ConversationContextPanel } from './ConversationContextPanel';
import { hasUsage, useConversationContext } from './use-conversation-context';

/** Composer control: a small ring with the share used; click opens the full breakdown. */
export function ContextUsageButton() {
  const { t, i18n } = useTranslation('chat');
  const query = useConversationContext();
  const usage = query.data;
  const summary = useMemo(
    () => (usage && hasUsage(usage) ? summarizeContext(usage) : undefined),
    [usage],
  );
  const [open, setOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  if (!usage && query.status === 'loading') return <Skeleton className="h-4 w-12" />;
  if (!usage && query.status === 'error')
    return (
      <IconButton label={t('context.retry')} onClick={() => void query.refetch()}>
        <RefreshCw />
      </IconButton>
    );
  const values = summary && {
    percent: `${summary.usedPercent}%`,
    used: formatTokenCount(summary.used, i18n.language),
    total: formatTokenCount(summary.limit, i18n.language),
  };

  return (
    <>
      <Popover
        open={open}
        onOpenChange={setOpen}
        side="top"
        align="end"
        sideOffset={8}
        className="max-h-(--radix-popover-content-available-height) w-92 overflow-y-auto overscroll-contain p-4"
        trigger={
          <ContextTrigger
            ratio={summary?.ratio}
            percent={summary?.usedPercent}
            open={open}
            aria-label={values ? t('composer.context', values) : t('context.unavailable')}
            tooltip={values ? t('composer.contextTooltip', values) : t('context.unavailable')}
          />
        }
      >
        <ConversationContextPanel
          onRequestClear={() => {
            setOpen(false);
            setConfirmClear(true);
          }}
        />
      </Popover>
      <ClearConversationDialog open={confirmClear} onOpenChange={setConfirmClear} />
    </>
  );
}

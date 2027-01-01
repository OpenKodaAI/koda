import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, Skeleton } from '@/design-system/primitives';
import { coreEntityId, useQuery } from '@/services';
import { Markdown } from '../blocks/text/Markdown';

export function SummaryLink({ compactionId }: { compactionId: `cmp_${string}` }) {
  const { t } = useTranslation('chat');
  const [open, setOpen] = useState(false);
  const result = useQuery('context.summary', { compactionId }, { enabled: open });
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        {t('context.viewSummary')}
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={t('context.summaryTitle')}
        closeLabel={t('common:actions.close')}
      >
        {result.status === 'loading' ? (
          <Skeleton lines={4} />
        ) : result.data ? (
          <>
            <p className="mb-3 text-xs text-fg-muted">
              {t('context.summaryRange', {
                from: result.data.coversFrom,
                to: result.data.coversTo,
              })}
            </p>
            <Markdown>{result.data.markdown}</Markdown>
          </>
        ) : (
          <div role="status" className="flex items-center gap-2">
            {t('context.noSummary')}
            {result.status === 'error' && result.error?.code !== 'context.no_summary' ? (
              <Button size="sm" variant="ghost" onClick={() => void result.refetch()}>
                {t('common:actions.retry')}
              </Button>
            ) : null}
          </div>
        )}
      </Dialog>
    </>
  );
}

/** Pruning and truncation also advance lastCompaction but have no summary to show. */
export function LastSummary({
  conversationId,
  compactionId,
}: {
  conversationId: string;
  compactionId: `cmp_${string}`;
}) {
  const list = useQuery('context.compactions', {
    conversationId: coreEntityId('cnv', conversationId) as `cnv_${string}`,
  });
  const item = list.data?.items.find((c) => c.id === compactionId);
  return item?.status === 'applied' && item.strategy === 'summary' ? (
    <SummaryLink compactionId={item.id} />
  ) : null;
}

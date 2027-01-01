import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@/services';
import { Button, Dialog, Skeleton } from '@/design-system/primitives';
import { Retry } from './Retry';

export function KnowledgeCitation({
  itemId,
  chunk,
  label,
  initialOpen = false,
}: {
  itemId: string;
  chunk: number;
  label: string;
  initialOpen?: boolean;
}) {
  const { t } = useTranslation('agents');
  const [open, setOpen] = useState(initialOpen);
  const result = useQuery('knowledge.chunk', { itemId, chunk }, { enabled: open });
  const data = result.data;
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        {label}
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={data?.title ?? label}
        closeLabel={t('common:actions.close')}
      >
        {data ? (
          <>
            <p>{data.headingPath.join(' / ')}</p>
            <p className="text-sm break-words whitespace-pre-wrap">{data.text}</p>
            {data.url && <p className="text-xs break-all">{data.url}</p>}
          </>
        ) : result.status === 'loading' ? (
          <Skeleton lines={3} />
        ) : (
          <>
            <p>{t('indexing.missing')}</p>
            <Retry retry={result.refetch} />
          </>
        )}
      </Dialog>
    </>
  );
}

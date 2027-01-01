import { useState } from 'react';
import { Download } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, toast } from '@/design-system/primitives';
import { useDataLayer } from '@/services';
import { download } from '@/shared/lib/download';

type LogPath = 'guardrails.audit' | 'audit.list';

export interface ExportLogProps {
  path: LogPath;
  file: string;
  table: (
    read: (cursor: string | undefined) => Promise<unknown>,
  ) => Promise<{ text: string; rows: number; truncated: boolean }>;
}

/** Saves every row of a log that Koda still has, from the first page on. */
export function ExportLog({ path, file, table }: ExportLogProps) {
  const { t } = useTranslation('settings');
  const { cache } = useDataLayer();
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const { text, rows, truncated } = await table((cursor) =>
        cache.direct(path, cursor === undefined ? {} : { cursor }),
      );
      download(file, new Blob([text], { type: 'text/csv' }));
      toast({
        title: t('log.exported', { file }),
        description: t(truncated ? 'log.newest' : 'log.rows', { count: rows }),
        tone: truncated ? 'warning' : 'success',
      });
    } catch {
      toast({ title: t('log.exportFailed'), tone: 'danger' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button
      size="sm"
      variant="secondary"
      loading={busy}
      icon={<Download strokeWidth={1.75} className="size-4" />}
      onClick={() => void save()}
    >
      {t('log.export')}
    </Button>
  );
}

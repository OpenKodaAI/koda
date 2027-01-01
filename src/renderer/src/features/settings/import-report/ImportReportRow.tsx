import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { useDataLayer, useQuery } from '@/services';
import { useDates } from '@/shared/preferences';
import { SettingRow } from '../components/SettingRow';
import { useDialogTrigger } from '../lib/use-dialog-trigger';
import { ImportReportDialog } from './ImportReportDialog';

/** Settings → Privacy & data: the report of the last import or restore, to read it again. */
export function ImportReportRow() {
  const { t } = useTranslation('settings');
  const dates = useDates();
  const local = useDataLayer().target !== 'pwa';
  const report = useQuery('storage.lastImportReport', {});
  const [open, setOpen] = useState(false);
  const button = useDialogTrigger(open);
  if (!local || !report.data) return null;
  return (
    <SettingRow
      id="importReport"
      description={
        <p className="text-xs text-fg-muted">
          {t(`importReport.about.${report.data.source}`, {
            date: dates.dateTime(report.data.importedAt),
          })}
        </p>
      }
    >
      <Button ref={button} size="sm" variant="secondary" onClick={() => setOpen(true)}>
        {t('actions.view')}
      </Button>
      {open ? <ImportReportDialog report={report.data} onClose={() => setOpen(false)} /> : null}
    </SettingRow>
  );
}

import { RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { useCommand } from '@/services';
import { restartToUpdate } from '../lib/install';
import { useUpdates } from '../lib/store';

/** What a person can do about the state. The state itself says a failure, so no toast repeats it. */
const SAID = { handled: ['update.network', 'update.verify_failed', 'update.install_failed'] };

export function UpdateActions() {
  const { t } = useTranslation('updates');
  const { update, waiting, set } = useUpdates();
  const check = useCommand('updates.check', SAID);
  const download = useCommand('updates.download', SAID);
  const page = useCommand('updates.openDownloadPage');
  if (!update || update.state === 'off' || update.state === 'downloading') return null;
  const checking = update.state === 'checking' || check.state === 'pending';
  if (update.state === 'ready')
    return waiting === update.version ? (
      <Button onClick={() => set({ waiting: undefined })}>{t('actions.cancelWait')}</Button>
    ) : (
      <Button variant="primary" onClick={() => void restartToUpdate()}>
        {t('actions.restart')}
      </Button>
    );
  if (update.state === 'available') {
    const get = update.mode === 'notify' ? page : download;
    return (
      <>
        <Button asChild variant="ghost">
          <a href={update.notesUrl} target="_blank" rel="noreferrer">
            {t('actions.notes')}
          </a>
        </Button>
        <Button
          variant="primary"
          loading={get.state === 'pending'}
          onClick={() => void get.run({})}
        >
          {t('actions.download')}
        </Button>
      </>
    );
  }
  return (
    <>
      {update.rolledBack ? (
        <Button
          variant="ghost"
          disabled={checking}
          onClick={() => void check.run({ installAnyway: true })}
        >
          {t('actions.installAnyway')}
        </Button>
      ) : null}
      <Button
        loading={checking}
        icon={<RefreshCw strokeWidth={1.75} className="size-4" />}
        onClick={() => void check.run({})}
      >
        {t(update.state === 'error' ? 'actions.retry' : 'actions.check')}
      </Button>
    </>
  );
}

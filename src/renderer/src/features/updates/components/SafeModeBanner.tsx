import { ShieldAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { useCommand, useConnection, useDataLayer, useQuery } from '@/services';

/** The Core runs in safe mode after it stopped several times (L01 §5.3), until somebody restarts it. */
export function SafeModeBanner() {
  const { safeMode } = useConnection();
  const local = useDataLayer().target !== 'pwa';
  return safeMode ? <Banner local={local} /> : null;
}

function Banner({ local }: { local: boolean }) {
  const { t } = useTranslation('updates');
  const { data } = useQuery('updates.recovery', {}, { enabled: local });
  const leave = useCommand('system.leaveSafeMode');
  const save = useCommand('app.exportDiagnostics', { cancelNotice: false });
  const back = useCommand('updates.goBack', { cancelNotice: false });
  const recovery = data?.recovery;
  const busy = [leave, save, back].some(({ state }) => state === 'pending');
  return (
    <section
      aria-label={t('safe.region')}
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 bg-warning-soft px-3 py-2 text-xs text-fg"
    >
      <ShieldAlert strokeWidth={1.75} className="size-3.5 shrink-0 text-warning" aria-hidden />
      <p role="status" className="min-w-60 flex-1">
        {t('safe.text')}
      </p>
      {local ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={busy} onClick={() => void leave.run({})}>
            {t('safe.restart')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            loading={save.state === 'pending'}
            disabled={busy}
            onClick={() => void save.run({ destination: { pick: true }, includeCrashDumps: false })}
          >
            {t('safe.export')}
          </Button>
          {recovery ? (
            // The system asks, and says what is lost (L29 §5.5).
            <Button
              size="sm"
              variant="ghost"
              loading={back.state === 'pending'}
              disabled={busy}
              onClick={() => void back.run({ version: recovery.previousVersion })}
            >
              {t('goBack.button', { version: recovery.previousVersion })}
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

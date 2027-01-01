import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Timestamp } from '@/design-system/primitives';
import { useQuery, type OutputOf } from '@/services';
import { QueryNotice } from '../../components/QueryNotice';
import { SettingRow } from '../../components/SettingRow';
import { SettingSwitch } from '../../components/SettingSwitch';
import { useDialogTrigger } from '../../lib/use-dialog-trigger';
import { useSettingValues } from '../../lib/use-setting-values';
import { RemoteAddress } from '../../remote/RemoteAddress';
import { crashAddress } from './crash-address';
import { CrashReportDialog } from './CrashReportDialog';

const ENABLED = 'diagnostics.crashUpload.enabled';
const ENDPOINT = 'diagnostics.crashUpload.endpoint';
type Status = OutputOf<'app.crashUploadStatus'>;

/** Off until a person says yes, after they saw what a report has (L29 §5.9.2). */
export function CrashReports() {
  const { t } = useTranslation('settings');
  const settings = useSettingValues();
  const status = useQuery('app.crashUploadStatus', {});
  const [open, setOpen] = useState(false);
  // Kept while the dialog goes away, so that it does not change its words on the way.
  const [asks, setAsks] = useState(false);
  const button = useDialogTrigger(open && !asks);
  const toggle = useDialogTrigger(open && asks);
  const show = (asking: boolean) => {
    setAsks(asking);
    setOpen(true);
  };
  const enabled = settings.values?.[ENABLED];
  const own = settings.values?.[ENDPOINT];
  const host = status.data?.endpointHost;
  const refused = Boolean(own) && status.status === 'ready' && host === undefined;
  if (settings.query.status !== 'ready')
    return (
      <SettingRow id="crashReports">
        <QueryNotice query={settings.query} />
      </SettingRow>
    );
  return (
    <>
      <SettingRow
        id="crashReports"
        below={
          <div className="flex flex-col items-start gap-2">
            {status.data ? (
              <State status={status.data} />
            ) : status.status === 'error' ? (
              <QueryNotice query={status} />
            ) : null}
            <Button ref={button} size="sm" variant="secondary" onClick={() => show(false)}>
              {t('crash.what')}
            </Button>
          </div>
        }
      >
        <SettingSwitch
          ref={toggle}
          rowId="crashReports"
          checked={enabled === true}
          disabled={typeof enabled !== 'boolean'}
          onCheckedChange={(next) => {
            if (next) show(true);
            else void settings.write('crashReports', ENABLED, false);
          }}
        />
      </SettingRow>
      <RemoteAddress
        id="crashAddress"
        value={typeof own === 'string' ? own : undefined}
        placeholder="https://key@sentry.example.com/1"
        parse={crashAddress}
        invalid={t('crash.addressInvalid')}
        onSave={(value) => settings.write('crashAddress', ENDPOINT, value ?? '')}
        note={
          refused ? (
            <p role="alert" className="text-xs text-danger">
              {t('crash.addressInvalid')}
            </p>
          ) : !own && host ? (
            <p className="text-xs text-fg-muted">{t('crash.addressOfVersion', { host })}</p>
          ) : null
        }
      />
      <CrashReportDialog
        open={open}
        onClose={() => setOpen(false)}
        onTurnOn={asks ? () => settings.write('crashReports', ENABLED, true) : undefined}
      />
    </>
  );
}

/** What is known of the reports: where they go, how many wait, and how the last one went. */
function State({ status }: { status: Status }) {
  const { t } = useTranslation('settings');
  const { enabled, endpointHost: host, queued, lastSentAt, lastError } = status;
  if (!enabled) return null;
  return (
    <div role="status" className="flex flex-col gap-1 text-xs text-fg-muted">
      <p>{host ? t('crash.goesTo', { host }) : t('crash.noAddress')}</p>
      {queued > 0 ? <p>{t('crash.waiting', { count: queued })}</p> : null}
      {lastError ? (
        <p className="text-danger">
          {lastError.status === null
            ? t('crash.nobodyAnswered')
            : t('crash.refused', { status: lastError.status })}
        </p>
      ) : null}
      {lastSentAt ? (
        <p>
          {t('crash.lastSent')} <Timestamp date={lastSentAt} />
        </p>
      ) : (
        <p>{t('crash.neverSent')}</p>
      )}
    </div>
  );
}

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { useCommand, useDataLayer, useQuery } from '@/services';
import { useDates } from '@/shared/preferences';
import { SettingRow } from '../../components/SettingRow';

/** What this build is, and the folder of its logs (L26 §5.10). Only on the computer of the Core. */
export function BuildRows() {
  const local = useDataLayer().target !== 'pwa';
  return local ? <Rows /> : null;
}

function Rows() {
  const { t } = useTranslation('settings');
  const dates = useDates();
  const { data } = useQuery('app.about', {});
  const reveal = useCommand('app.revealPath');
  const [copied, setCopied] = useState(false);
  if (!data || !('commit' in data)) return null;
  const about = Object.entries(data).map(([key, value]) => `${key}: ${value ?? 'unknown'}`);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(about.join('\n'));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <>
      <SettingRow
        id="buildDetails"
        description={
          <p className="flex flex-col gap-0.5 text-xs text-fg-muted">
            <span>
              {t('about.build', {
                commit: data.commit?.slice(0, 10) ?? t('about.unknown'),
                date: data.buildDate ? dates.day(data.buildDate) : t('about.unknown'),
              })}
            </span>
            <span>
              {t(`about.track.${data.signingTrack}`)} · {t(`about.mode.${data.updateMode}`)}
            </span>
          </p>
        }
      >
        <Button onClick={() => void copy()} onBlur={() => setCopied(false)}>
          <span role="status">{t(copied ? 'about.copied' : 'about.copy')}</span>
        </Button>
      </SettingRow>
      <SettingRow id="logsFolder">
        <Button
          loading={reveal.state === 'pending'}
          onClick={() => void reveal.run({ which: 'logs' })}
        >
          {t('actions.open')}
        </Button>
      </SettingRow>
    </>
  );
}

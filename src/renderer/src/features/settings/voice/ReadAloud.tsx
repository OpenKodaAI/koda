import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { readAloud, stopReading, useReading, useSystemVoice } from '@/features/voice';
import { Button } from '@/design-system/primitives';
import { SettingRow } from '../components/SettingRow';
import { SPEAKING_BRANDS } from './brands';

const SAMPLE = 'settings-sample';

/** What reads a message aloud: a connected model, else a voice of the system. */
export function ReadAloud({ model }: { model: string | undefined }) {
  const { t, i18n } = useTranslation('settings');
  const system = useSystemVoice(i18n.language);
  const reading = useReading() === SAMPLE;
  return (
    <SettingRow
      id="readAloudWith"
      detail={
        model ?? (system ? t('voice.readBySystem', { voice: system }) : t('voice.readByNothing'))
      }
      below={
        model ? null : (
          <p className="text-sm text-fg-muted">
            {t(system ? 'voice.readBetter' : 'voice.readMissing', {
              brands: SPEAKING_BRANDS.join(', '),
            })}{' '}
            <Link to="/providers" className="text-fg underline underline-offset-2">
              {t('voice.connect')}
            </Link>
          </p>
        )
      }
    >
      {!model && system ? (
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            reading ? stopReading() : readAloud(SAMPLE, t('voice.sample'), i18n.language)
          }
        >
          {t(reading ? 'voice.stopSample' : 'voice.playSample')}
        </Button>
      ) : null}
    </SettingRow>
  );
}

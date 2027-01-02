import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge, Button } from '@/design-system/primitives';
import { permissionPlace } from '@/features/voice';
import { useCommand, useDataLayer, useQuery } from '@/services';
import { QueryNotice } from '../components/QueryNotice';
import { SettingRow } from '../components/SettingRow';

/**
 * What the system says about the microphone, and the next step. The page of the system is offered
 * only after a no: macOS lists Koda there only once it asked (L14 §5.5.2).
 */
export function Microphone() {
  const { t } = useTranslation('settings');
  const { target } = useDataLayer();
  const place = permissionPlace(target);
  const query = useQuery('voice.microphone', {}, { enabled: place !== 'browser' });
  const allow = useCommand('voice.allowMicrophone', { failNotice: false });
  const { refetch } = query;
  useEffect(() => {
    if (place === 'browser') return;
    // Somebody comes back from the settings of the system.
    const again = () => void refetch();
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, [place, refetch]);

  if (place !== 'browser' && !query.data)
    return (
      <SettingRow id="microphone">
        <QueryNotice query={query} />
      </SettingRow>
    );
  const state = place === 'browser' ? 'browser' : (query.data?.state ?? 'unknown');
  const text =
    state === 'denied' ? `voice.microphone.denied.${place}` : `voice.microphone.${state}`;
  return (
    <SettingRow
      id="microphone"
      description={
        state === 'granted' ? undefined : <p className="text-sm text-fg-muted">{t(text)}</p>
      }
      below={
        allow.state === 'error' ? (
          <p role="alert" className="text-sm text-danger">
            {t('voice.microphone.failed')}
          </p>
        ) : null
      }
    >
      {state === 'granted' ? (
        <Badge size="sm" dot tone="success" role="status">
          {t('voice.microphone.granted')}
        </Badge>
      ) : null}
      {state === 'not-determined' ? (
        <Button
          size="sm"
          disabled={allow.state === 'pending'}
          onClick={() => void allow.run({ action: 'ask' })}
        >
          {t('voice.microphone.ask')}
        </Button>
      ) : null}
      {state === 'denied' && (place === 'mac' || place === 'win') ? (
        <Button
          size="sm"
          disabled={allow.state === 'pending'}
          onClick={() => void allow.run({ action: 'settings' })}
        >
          {t(`voice.microphone.open.${place}`)}
        </Button>
      ) : null}
    </SettingRow>
  );
}

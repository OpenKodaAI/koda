import { Lock } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Cover, CoverTitle } from '@/design-system/primitives';
import { phone } from '@/services';
import { PhoneScreen } from './PhoneScreen';

/**
 * Covers the app after 15 minutes without a command (L24 §5.9). What was open stays beneath, where
 * nobody can read it, and comes back as it was.
 */
export function LockScreen() {
  const { t } = useTranslation();
  const [state, setState] = useState<'idle' | 'asking' | 'failed'>('idle');
  const unlock = async () => {
    setState('asking');
    try {
      await phone()?.session.unlock();
    } catch {
      setState('failed');
    }
  };
  return (
    <Cover>
      <PhoneScreen
        icon={<Lock strokeWidth={1.75} />}
        title={t('pwa.lock.title')}
        heading={CoverTitle}
        description={t('pwa.lock.body')}
      >
        <Button
          variant="primary"
          size="lg"
          autoFocus
          loading={state === 'asking'}
          onClick={() => void unlock()}
        >
          {t('pwa.lock.unlock')}
        </Button>
        <p role="alert" className="text-sm text-warning empty:hidden">
          {state === 'failed' ? t('pwa.lock.failed') : ''}
        </p>
      </PhoneScreen>
    </Cover>
  );
}

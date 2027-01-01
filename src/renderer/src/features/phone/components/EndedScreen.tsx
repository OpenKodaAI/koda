import { CircleArrowUp, Clock } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { phone } from '@/services';
import { PhoneScreen } from './PhoneScreen';

/** The access ran out. The key stays: the computer can renew it (L24 §5.6). */
export function ExpiredScreen() {
  const { t } = useTranslation();
  return (
    <PhoneScreen
      icon={<Clock strokeWidth={1.75} />}
      title={t('pwa.expired.title')}
      description={t('pwa.expired.body')}
    >
      <div className="flex w-full flex-col gap-2">
        <Button variant="primary" size="lg" onClick={() => location.reload()}>
          {t('pwa.expired.retry')}
        </Button>
        <Button variant="ghost" size="lg" onClick={() => phone()?.runtime.startOver()}>
          {t('pwa.expired.pair')}
        </Button>
      </div>
    </PhoneScreen>
  );
}

/** This app and the Core cannot talk (L24 §6). The title names the side that is behind. */
export function IncompatibleScreen({ update }: { update: 'relay' | 'computer' | 'device' }) {
  const { t } = useTranslation();
  return (
    <PhoneScreen
      icon={<CircleArrowUp strokeWidth={1.75} />}
      title={t(`pwa.incompatible.${update}`)}
      description={t('pwa.incompatible.body')}
    >
      <Button variant="primary" size="lg" onClick={() => location.reload()}>
        {t('pwa.incompatible.retry')}
      </Button>
    </PhoneScreen>
  );
}

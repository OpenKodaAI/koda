import { Fingerprint } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, Spinner } from '@/design-system/primitives';
import { phone, type PairingView } from '@/services';
import { PhoneScreen } from './PhoneScreen';

const FAILED = ['rejected', 'expired', 'failed'] as const;
const failureOf = (state: PairingView['state']) => FAILED.find((one) => one === state);

/** From the code to the yes of the computer: the digits that both screens show (L24 §5.4). */
export function PairingScreen({ pairing }: { pairing: PairingView }) {
  const { t } = useTranslation();
  const { state, sas, biometric } = pairing;
  const failure = failureOf(state);
  if (failure)
    return (
      <PhoneScreen
        mood="error"
        title={t('pwa.pair.title')}
        description={<span role="alert">{t(`pwa.pair.${failure}`)}</span>}
        actions={
          <Button variant="primary" size="lg" onClick={() => phone()?.runtime.startOver()}>
            {t('pwa.pair.again')}
          </Button>
        }
      />
    );
  if (state === 'approved') return <PhoneScreen mood="success" title={t('pwa.pair.approved')} />;
  if (!sas) return <PhoneScreen mood="thinking" title={t('pwa.pair.connecting')} />;
  return (
    <PhoneScreen
      mood="waiting"
      title={t('pwa.pair.compare')}
      description={t('pwa.pair.compareBody')}
    >
      <output aria-label={t('pwa.pair.digits')} className="flex gap-4 text-fg tabular select-text">
        {/* Two groups are compared faster than six digits. */}
        {[sas.slice(0, 3), sas.slice(3)].map((half, index) => (
          <span
            key={index}
            className="text-4xl rounded-2xl bg-surface px-4 py-3 font-medium tracking-[0.15em]"
          >
            {half}
          </span>
        ))}
      </output>
      <p role="status" className="flex items-center gap-2 text-sm text-fg-muted">
        <Spinner size={14} />
        {t('pwa.pair.waiting')}
      </p>
      {biometric === 'unavailable' ? null : biometric === 'set' ? (
        <p role="status" className="flex items-center gap-2 text-sm text-success">
          <Fingerprint strokeWidth={1.75} className="size-4" aria-hidden />
          {t('pwa.pair.biometricSet')}
        </p>
      ) : (
        <div className="flex flex-col items-center gap-2 pt-6">
          <Button
            size="lg"
            icon={<Fingerprint strokeWidth={1.75} />}
            loading={biometric === 'asking'}
            onClick={() => void phone()?.runtime.setUpBiometric()}
          >
            {t('pwa.pair.biometric')}
          </Button>
          <p className="text-xs text-fg-muted">{t('pwa.pair.biometricBody')}</p>
        </div>
      )}
    </PhoneScreen>
  );
}

import { MonitorSmartphone, ScanQrCode, Settings } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Fold, Input } from '@/design-system/primitives';
import { phone, type PhoneView } from '@/services';
import { PhoneScreen } from './PhoneScreen';

const STEPS = [
  { id: 'open', icon: Settings },
  { id: 'show', icon: MonitorSmartphone },
  { id: 'scan', icon: ScanQrCode },
] as const;

/**
 * A phone without access: three steps to the code. The address can be pasted instead, because an
 * app of the home screen has a storage of its own on some phones, and the camera opens the browser.
 */
export function PairScreen({ why }: Pick<Extract<PhoneView, { at: 'unpaired' }>, 'why'>) {
  const { t } = useTranslation();
  const [address, setAddress] = useState('');
  return (
    <PhoneScreen mood="idle" title={t('pwa.pair.title')}>
      {why ? (
        <p role="alert" className="text-sm text-warning">
          {t(`pwa.pair.why.${why}`)}
        </p>
      ) : null}
      <ol className="flex w-full flex-col gap-5 text-left">
        {STEPS.map(({ id, icon: Icon }) => (
          <li key={id} className="flex items-center gap-4">
            <span
              aria-hidden
              className="flex size-10 shrink-0 items-center justify-center rounded-full bg-control text-fg-secondary"
            >
              <Icon strokeWidth={1.75} className="size-5" />
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="text-base font-medium text-fg">{t(`pwa.pair.steps.${id}`)}</span>
              <span className="text-sm text-fg-muted">{t(`pwa.pair.steps.${id}Hint`)}</span>
            </span>
          </li>
        ))}
      </ol>
      <div className="w-full text-left">
        <Fold title={t('pwa.pair.installed')}>
          <form
            className="flex w-full flex-col gap-3 pt-1 pb-2"
            onSubmit={(event) => {
              event.preventDefault();
              phone()?.runtime.pairWith(address);
            }}
          >
            <Input
              type="url"
              inputMode="url"
              autoComplete="off"
              aria-label={t('pwa.pair.address')}
              placeholder={t('pwa.pair.address')}
              value={address}
              onChange={(event) => setAddress(event.target.value)}
            />
            <Button type="submit" variant="primary" size="lg" disabled={!address.trim()}>
              {t('pwa.pair.submit')}
            </Button>
          </form>
        </Fold>
      </div>
    </PhoneScreen>
  );
}

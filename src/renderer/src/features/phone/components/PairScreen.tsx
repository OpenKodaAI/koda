import { Smartphone } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Field, Input } from '@/design-system/primitives';
import { phone, type PhoneView } from '@/services';
import { PhoneScreen } from './PhoneScreen';

/**
 * A phone without access. It scans the code with its camera, or gets the address pasted: an app of
 * the home screen has a storage of its own on some phones, and the camera opens the browser.
 */
export function PairScreen({ why }: Pick<Extract<PhoneView, { at: 'unpaired' }>, 'why'>) {
  const { t } = useTranslation();
  const [address, setAddress] = useState('');
  return (
    <PhoneScreen
      icon={<Smartphone strokeWidth={1.75} />}
      title={t('pwa.pair.title')}
      description={t('pwa.pair.body')}
    >
      {why ? (
        <p role="alert" className="text-sm text-warning">
          {t(`pwa.pair.why.${why}`)}
        </p>
      ) : null}
      <form
        className="flex w-full flex-col gap-3 text-left"
        onSubmit={(event) => {
          event.preventDefault();
          phone()?.runtime.pairWith(address);
        }}
      >
        <Field label={t('pwa.pair.address')} hint={t('pwa.pair.installed')}>
          <Input
            type="url"
            inputMode="url"
            autoComplete="off"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
          />
        </Field>
        <Button type="submit" variant="primary" size="lg" disabled={!address.trim()}>
          {t('pwa.pair.submit')}
        </Button>
      </form>
    </PhoneScreen>
  );
}

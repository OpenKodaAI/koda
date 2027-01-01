import { useEffect, type ReactNode } from 'react';
import { phone, useConnection, usePhone } from '@/services';
import { usePreferences } from '@/shared/preferences';
import { ExpiredScreen, IncompatibleScreen } from './EndedScreen';
import { LockScreen } from './LockScreen';
import { PairingScreen } from './PairingScreen';
import { PairScreen } from './PairScreen';

/** The phone's own screens in front of the app (L24 §9, L30 §4.1). */
export function PhoneGate({ children }: { children: ReactNode }) {
  const { view } = usePhone();
  const { state, question } = useConnection();
  const locale = usePreferences((preferences) => preferences.locale);
  const paired = view.at === 'app';
  // The service worker writes the notifications, and it cannot read `localStorage`.
  useEffect(() => {
    if (paired) phone()?.session.keepLocale(locale);
  }, [paired, locale]);

  switch (view.at) {
    case 'starting':
      return null;
    case 'unpaired':
      return <PairScreen why={view.why} />;
    case 'pairing':
      return <PairingScreen pairing={view.pairing} />;
    case 'expired':
      return <ExpiredScreen />;
    case 'incompatible':
      return <IncompatibleScreen update={view.update} />;
    case 'app': {
      if (state === 'incompatible') return <IncompatibleScreen update="device" />;
      // Not the state: without a network the phone is still locked.
      return (
        <>
          {children}
          {question === undefined ? null : <LockScreen />}
        </>
      );
    }
  }
}

import { Bell, BellOff, Fingerprint, LogOut } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MenuItem, MenuSeparator, toast } from '@/design-system/primitives';
import { canConfirm, phone, phonePush, usePhone, type PushState } from '@/services';
import { usePhoneDialogs } from '../lib/dialogs';

const icon = { strokeWidth: 1.75 } as const;

/** What the menu of the user has on a phone instead of "Quit" (L24 §9). */
export function PhoneMenuItems() {
  const { t } = useTranslation();
  const { own } = usePhone();
  const [push, setPush] = useState<PushState>('unsupported');
  const [biometric, setBiometric] = useState(false);
  useEffect(() => {
    let current = true;
    void phonePush.state().then((state) => current && setPush(state));
    void canConfirm().then((can) => current && setBiometric(can));
    return () => {
      current = false;
    };
  }, []);

  const register = () =>
    phone()
      ?.session.setUpBiometric()
      .then(
        () => toast({ title: t('pwa.menu.biometricDone') }),
        () => toast({ title: t('pwa.menu.biometricFailed'), tone: 'danger' }),
      );
  const togglePush = () =>
    phonePush
      .set(push !== 'on')
      .catch(() => toast({ title: t('pwa.menu.pushFailed'), tone: 'danger' }));

  return (
    <>
      <MenuSeparator />
      {biometric && own && !own.webauthnRegistered ? (
        <MenuItem icon={<Fingerprint {...icon} />} onSelect={() => void register()}>
          {t('pwa.menu.biometric')}
        </MenuItem>
      ) : null}
      {push === 'unsupported' ? null : (
        <MenuItem
          icon={push === 'on' ? <BellOff {...icon} /> : <Bell {...icon} />}
          disabled={push === 'blocked'}
          onSelect={() => void togglePush()}
        >
          {t(
            `pwa.menu.${push === 'on' ? 'pushOff' : push === 'blocked' ? 'pushBlocked' : 'pushOn'}`,
          )}
        </MenuItem>
      )}
      <MenuItem
        icon={<LogOut {...icon} />}
        onSelect={() => usePhoneDialogs.setState({ signOut: true })}
      >
        {t('pwa.menu.signOut')}
      </MenuItem>
    </>
  );
}

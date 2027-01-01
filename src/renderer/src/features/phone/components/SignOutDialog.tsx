import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@/design-system/primitives';
import { phone } from '@/services';
import { usePhoneDialogs } from '../lib/dialogs';

/** Sign out: the computer forgets this phone, and the phone forgets everything (L24 §9). */
export function SignOutDialog() {
  const { t } = useTranslation();
  const open = usePhoneDialogs((state) => state.signOut);
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(signOut) => usePhoneDialogs.setState({ signOut })}
      title={t('pwa.menu.signOutTitle')}
      description={t('pwa.menu.signOutBody')}
      confirmLabel={t('pwa.menu.signOut')}
      cancelLabel={t('actions.cancel')}
      onConfirm={() => phone()?.session.signOut()}
    />
  );
}

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { toast } from '@/design-system/primitives';
import { runCommand, type CoreAutomation } from '@/services';
import { readQuery } from '@/services/data/read';
import { ON_THIS_COMPUTER } from '@/services/principal';
import { i18n } from '@/shared/i18n';

/** That this window made the offer. Everything else about the login item is in the Core. */
const useOffer = create<{ made: boolean }>()(
  persist((): { made: boolean } => ({ made: false }), { name: 'koda.login-offer' }),
);

/**
 * Once, with the first enabled schedule: Koda has to run for it, and a login item is added only when
 * the user asks (L26 §5.7).
 */
export async function offerLaunchAtLogin(
  row: Pick<CoreAutomation, 'enabled' | 'trigger'>,
): Promise<void> {
  if (!ON_THIS_COMPUTER || useOffer.getState().made) return;
  if (!row.enabled || row.trigger.kind !== 'schedule') return;
  const settings = await readQuery('settings.all', {}).catch(() => undefined);
  if (settings?.workspace.launchAtLogin !== false) return;
  useOffer.setState({ made: true });
  toast({
    title: i18n.t('automations:loginOffer.title'),
    description: i18n.t('automations:loginOffer.description'),
    duration: 20_000,
    action: {
      label: i18n.t('automations:loginOffer.accept'),
      onClick: () =>
        void runCommand('settings.set', { key: 'launchAtLogin', value: true }).catch(
          () => undefined,
        ),
    },
  });
}

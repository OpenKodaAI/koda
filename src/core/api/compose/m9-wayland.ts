import type { PortalTokens } from '../../computer';
import type { SecretStore } from '../../secrets';
import type { SettingsService } from '../../settings';
import { KodaError, isKodaError } from '../../kernel';
import type { Kernel } from './types';

/** The owner of the token in the vault, which "Forget" removes (L03 §5.3). */
export const PORTAL_TOKEN = 'wayland-portal';
const OPT_IN = 'computer.desktop.uinputOptIn';

/** The restore token of the Wayland portal (L23 §5.4). Its value goes to the driver alone. */
export function portalTokens(
  k: Pick<Kernel, 'db' | 'logger'>,
  secrets: Pick<SecretStore, 'computerToken' | 'setComputerToken' | 'deleteOwned' | 'resolve'>,
): PortalTokens {
  const quietly = async <T>(work: () => T): Promise<T | undefined> => {
    try {
      return work();
    } catch (error) {
      // A locked vault costs a question of the portal and no session.
      const code = isKodaError(error) ? error.code : 'core.internal';
      k.logger.warn('computer.portal_token_unavailable', { code });
      return undefined;
    }
  };
  return {
    read: () =>
      quietly(() => {
        const ref = secrets.computerToken(PORTAL_TOKEN);
        return ref && secrets.resolve(ref);
      }),
    keep: async (token) =>
      void (await quietly(() => secrets.setComputerToken(PORTAL_TOKEN, token))),
    forget: async () =>
      void (await quietly(() =>
        k.db.write((tx) => secrets.deleteOwned(tx, 'computer', PORTAL_TOKEN, 'system')),
      )),
  };
}

/**
 * `settings.set` with the question of L23 §5.4: the opt-in to `uinput` is stored after the person
 * read on this computer what it means. Without a window to ask in it is refused.
 */
export function confirmsUinput(
  k: Pick<Kernel, 'ports'>,
  { settings, set }: Pick<SettingsService, 'settings' | 'set'>,
): SettingsService['set'] {
  return async (input, principal) => {
    if (input.key === OPT_IN && input.value === true && !(await settings.get(OPT_IN))) {
      const bridge = k.ports.hostBridge;
      if (!bridge) throw new KodaError('core.no_host');
      const { confirmed } = await bridge.call('os.confirm', {
        titleKey: 'computer.desktop.uinput_title',
        detailKey: 'computer.desktop.uinput_warning',
      });
      if (!confirmed) throw new KodaError('rpc.cancelled');
    }
    return set(input, principal);
  };
}

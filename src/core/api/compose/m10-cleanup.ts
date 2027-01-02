import type { ProviderBrand } from '@koda/contracts/entities/provider';
import { createRemoteWipe } from '../../hosts';
import type { WipeOutcome } from '../../storage';
import type { DesktopAutonomy } from './m10-autonomy-desktop';
import type { HostLinks } from './m10-hosts';
import type { Kernel } from './types';

/** Leaving the hosts for good (L24b §5.23, L02 §5.11). */

/** The page of each vendor where a person ends a key that a host has a copy of. */
const KEY_PAGES: Partial<Record<ProviderBrand, string>> = {
  anthropic: 'https://platform.claude.com/settings/keys',
  openai: 'https://platform.openai.com/api-keys',
  google: 'https://aistudio.google.com/apikey',
  xai: 'https://console.x.ai',
  openrouter: 'https://openrouter.ai/settings/keys',
  mistral: 'https://console.mistral.ai/api-keys',
  deepseek: 'https://platform.deepseek.com/api_keys',
  kimi: 'https://www.kimi.ai/code/console',
  minimax: 'https://platform.minimax.io/console/plan',
};
/** What a list of copied keys says about a vendor. */
export const keyPageOf = (brand: string): { vendor: string; rotateUrl?: string } => {
  const rotateUrl = KEY_PAGES[brand as ProviderBrand];
  return { vendor: brand, ...(rotateUrl ? { rotateUrl } : {}) };
};

/** Step 4 of `storage.wipe`: one row for each host that may have something of this computer. */
export function hostsOfWipe(
  k: Kernel,
  deps: { links: HostLinks; autonomy(): DesktopAutonomy | undefined },
): () => Promise<WipeOutcome> {
  const { links } = deps;
  const wipe = createRemoteWipe({
    clock: k.clock,
    logger: k.logger.child({ module: 'hosts' }),
    rows: links.rows,
    links: links.links,
    close: (hostId) => links.forgotten(hostId),
    remove: links.removeNow,
    revoke: async (hostId) => (await deps.autonomy()?.module.revoke(hostId)) ?? [],
  });
  return async () =>
    (await wipe()).flatMap(({ name, error, unrevoked }) => [
      { step: 'hosts', target: name, ok: !error, ...(error ? { errorKey: error } : {}) },
      ...unrevoked.map((target) => ({
        ...{ step: 'integrations', target, ok: false },
        errorKey: 'integrations.revoke_manually' as const,
      })),
    ]);
}

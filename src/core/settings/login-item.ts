import { parseBridgeResult } from '@koda/contracts/host-bridge';
import type { SettingsContext } from './context';
import { readValue } from './values';
import { commitWrites, planWrite } from './writes';

/**
 * L26 §5.7: the login item is re-read from main at boot. When the user removed it in the OS while
 * `launchAtLogin` is on, the setting becomes `false` (written by `system`, without asking main to
 * change the login item again). An unknown answer (`null`, a headless Core, a failed call) keeps
 * the setting. Never rejects: a failure is logged.
 */
export async function syncLoginItem(ctx: SettingsContext): Promise<void> {
  let answer: unknown;
  try {
    answer = await ctx.host.call('os.getLoginItem', {});
  } catch (error) {
    ctx.logger.debug('os.getLoginItem failed', { error });
    return;
  }
  const parsed = parseBridgeResult('core-to-main', 'os.getLoginItem', answer);
  if (!parsed.success || parsed.data.openAtLogin !== false) return;
  try {
    const base = await ctx.base();
    if (readValue(ctx.store, base, 'launchAtLogin', 'local-desktop') !== true) return;
    commitWrites(ctx, [planWrite(ctx, base, 'launchAtLogin', false, 'system')], 'system');
  } catch (error) {
    // Runs unawaited at boot: never a rejection; the next boot tries again.
    ctx.logger.warn('login item sync failed', { error });
  }
}

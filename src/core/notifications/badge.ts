import type { NotificationsDeps } from './ports';

/**
 * The app badge (L25 §5.12). It follows the newest number: changes that arrive while main answers
 * become one call, and a refusal is tried again with the next change.
 */
export function createBadge(deps: Pick<NotificationsDeps, 'host' | 'logger'>) {
  let wanted = 0;
  let shown: number | undefined;
  let busy = false;

  async function follow(host: NonNullable<NotificationsDeps['host']>) {
    busy = true;
    try {
      while (shown !== wanted) {
        const next = wanted;
        await host.badge(next);
        shown = next;
      }
    } catch (error) {
      shown = undefined;
      deps.logger.debug('badge not set', { error });
    } finally {
      busy = false;
    }
  }

  return {
    set(count: number): void {
      wanted = count;
      if (deps.host && !busy && shown !== wanted) void follow(deps.host);
    },
  };
}

import {
  parseBridgeResult,
  type BridgeParams,
  type BridgeResult,
  type MainToCoreMessage,
} from '@koda/contracts/host-bridge';
import type { OsPermissionItem } from '@koda/contracts/permissions-bridge';
import type { DesktopPlatform } from '../../computer';
import { KodaError } from '../../kernel';
import type { PermissionsFacade } from '../routes/system';
import type { Kernel } from './types';

type Method = 'os.permissions.read' | 'os.permissions.request';

/**
 * `system.permissions.*` (L26 §5.14): what main reads of the system, with the two things that only
 * the Core knows. Its self-test finds a grant that does not work, and a notification that the system
 * refused says that they are off.
 */
export function buildPermissions(
  k: Kernel,
  deps: { desktop: DesktopPlatform | undefined; notificationsBlocked(): boolean },
) {
  const { hostBridge } = k.ports;
  const logger = k.logger.child({ module: 'permissions' });

  async function ask<M extends Method>(
    method: M,
    params: BridgeParams<M>,
  ): Promise<BridgeResult<M>> {
    if (!hostBridge) throw new KodaError('core.no_host', { detail: method });
    const answer = parseBridgeResult('core-to-main', method, await hostBridge.call(method, params));
    if (!answer.success) throw new KodaError('core.internal', { detail: method });
    return answer.data as BridgeResult<M>;
  }

  async function read(): Promise<OsPermissionItem[]> {
    // A Core without an app beside it has nobody to ask.
    if (!hostBridge) return [];
    const { items } = await ask('os.permissions.read', {});
    const tested = items.some(({ kind }) => kind === 'screen' || kind === 'accessibility')
      ? await deps.desktop?.permissions({ test: false }).catch(() => undefined)
      : undefined;
    return items.map((item) => {
      const { kind } = item;
      if (kind === 'notifications' && deps.notificationsBlocked()) return { kind, state: 'denied' };
      const stale = (kind === 'screen' || kind === 'accessibility') && tested?.[kind] === 'stale';
      return stale ? { kind, state: 'stale' } : item;
    });
  }

  /** A new grant may still not work, so it is tested, and every window reads again. */
  async function changed(): Promise<void> {
    await deps.desktop?.permissions({ test: true }).catch((error: unknown) => {
      logger.debug('the self-test did not run', { error });
    });
    k.db.write((tx) =>
      k.feed.append(tx, [
        { topic: 'app', entityId: null, op: 'invalidate' },
        { topic: 'computer', entityId: null, op: 'invalidate' },
        // The page of the voice shows the microphone too (L14 §5.5.2).
        { topic: 'voice', entityId: null, op: 'invalidate' },
      ]),
    );
  }

  const services: PermissionsFacade = {
    list: async () => ({ items: await read() }),
    async request({ kind, still }) {
      const state = (await read()).find((item) => item.kind === kind)?.state;
      const value = await ask('os.permissions.request', {
        kind,
        ...(state === 'stale' ? { stale: true } : {}),
        ...(still === undefined ? {} : { still }),
      });
      return { value, changeSeq: k.feed.head() };
    },
  };
  return {
    services,
    hostMessage(message: MainToCoreMessage): boolean {
      if (message.type !== 'os.permissionsChanged') return false;
      void changed().catch((error: unknown) => {
        logger.warn('a new permission was not announced', { error });
      });
      return true;
    },
  };
}

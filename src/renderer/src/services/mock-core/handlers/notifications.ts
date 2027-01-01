import { fail, optionalKey, result, str } from '../kernel';
import type { MockHandlers } from './types';

/** `notifications.*` (L25 §3.2). No desktop shell stands behind the mock, so nothing is shown. */
export const notificationHandlers: MockHandlers = {
  'notifications.test': () => fail('core.no_host'),
  /** No system is asked here. */
  'notifications.status': () => ({ blocked: false }),
  // A window belongs to the client that named it first (R4102).
  'notifications.setPresence': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'notifications.setPresence', () => {
      const windowId = str(input, 'windowId');
      const owner = ctx.state.windows.get(windowId) ?? ctx.clientId;
      if (owner !== ctx.clientId) fail('rpc.forbidden');
      ctx.state.windows.set(windowId, owner);
      return result({ ok: true }, ctx.kernel.head);
    }),
};

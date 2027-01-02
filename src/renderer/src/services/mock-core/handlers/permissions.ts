import { optionalKey, result, str } from '../kernel';
import type { OsPermission } from '@koda/contracts/views/permissions';
import type { MockHandlers } from './types';

/** `system.permissions.*` (L26 §5.14), as a Mac answers them. */
export const permissionHandlers: MockHandlers = {
  'system.permissions.list': (_input, ctx) => ({
    items: ctx.state.computer.platform.systemPermissions(),
  }),
  'system.permissions.request': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'system.permissions.request', () => {
      const outcome = ctx.state.computer.platform.ask(str(input, 'kind') as OsPermission);
      return result({ outcome }, ctx.kernel.head);
    }),
};

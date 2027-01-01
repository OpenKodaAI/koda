import * as z from 'zod';
import { PERMISSION_KEY, type InboxService } from '../../inbox';
import type { DesktopPlatform } from '../../computer';
import type { Kernel } from './types';

const Missing = z.object({
  permission: z.enum(['screen', 'accessibility']),
  state: z.enum(['missing', 'stale']),
});

/**
 * The item `inbox.computer_permission` ends when the permission is there (L25 §5.2, R4829). No event
 * says so, because the system does not tell: whoever reads the permissions finds out. `stale` means
 * that the flag was wrong, so only a passed self-test ends it.
 */
export function watchPermissions(
  k: Pick<Kernel, 'db'>,
  platform: DesktopPlatform,
  inbox: { get(): Pick<InboxService, 'resolve'> },
): DesktopPlatform {
  const open = k.db.conn
    .prepare<[string], string>(
      'select title_params from inbox_items where coalesce_key = ? and read_at is null',
    )
    .pluck();
  return {
    ...platform,
    async permissions(options) {
      const now = await platform.permissions(options);
      const params = open.get(PERMISSION_KEY);
      const { data: told } = Missing.safeParse(params === undefined ? null : JSON.parse(params));
      if (!told || (told.state === 'stale' && !options.test)) return now;
      const state = now[told.permission];
      if (state === 'granted' || state === 'unsupported')
        k.db.write((tx) => inbox.get().resolve({ coalesceKey: PERMISSION_KEY }, 'closed', tx));
      return now;
    },
  };
}

import type { InboxService } from '../../inbox';
import type { InstallDeps } from '../../runtimes';
import type { Kernel } from './types';

export function runtimeNotices(k: Kernel, inbox: InboxService): NonNullable<InstallDeps['notice']> {
  return (key, runtime, id) => {
    const titleKey =
      key === 'provider.cli_signed_out' ? 'inbox.cli_signed_out' : 'inbox.runtime_blocked';
    k.db.write((tx) =>
      inbox.add(
        {
          href: '/providers',
          kind: 'notice',
          titleKey,
          titleParams: { runtime },
          coalesceKey: key + ':' + (id ?? runtime),
          eventSeq: 0,
          at: k.clock.now(),
        },
        tx,
      ),
    );
  };
}

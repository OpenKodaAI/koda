import type { HostSandboxStatus } from '../../sandbox';
import type { HostLinks } from './m10-hosts';
import { servesWork } from './m10-host-use';

/** The key for a mechanism that is there and did not start for a command (L09 §5.10). */
export const START_FAILED = 'guardrails.sandbox.reason.start_failed';

/** The sandbox of each host, as its last probe and its last command found it (L24b §5.7). */
export function hostSandboxes(rows: () => HostLinks['rows']): HostSandboxStatus {
  const of = (hostId: string) => {
    const row = rows().find(hostId);
    return servesWork(row) ? row : undefined;
  };
  return {
    status(hostId) {
      const row = of(hostId);
      if (!row) return null;
      const sandbox = row.capabilities?.sandbox;
      // Nothing is known before the first probe, and no command runs before it either.
      if (!sandbox || sandbox.reasonKey === START_FAILED) return 'unavailable';
      return sandbox.mechanism === null ? 'unsandboxed' : 'active';
    },
    reasonKey: (hostId) => of(hostId)?.capabilities?.sandbox.reasonKey ?? null,
    ids: () =>
      rows()
        .all()
        .filter(servesWork)
        .map((row) => row.id),
  };
}

import { useCommand, type HostView } from '@/services';
import { useHostJob } from './use-host-job';

/** Installs and updates the Koda of a host, and knows the job that this window follows (L24b §5.13). */
export function useHostCore(host: HostView) {
  const id = host.id as `hst_${string}`;
  const installing = useCommand('hosts.installCore');
  const updating = useCommand('hosts.updateCore');
  const { follow, ...job } = useHostJob();
  return {
    ...job,
    pending: installing.state === 'pending' || updating.state === 'pending',
    refused: installing.error ?? updating.error,
    /** `portableAckVersion`: the person accepted the text for a host without a build of its own. */
    install: (accepted: { portableAckVersion?: number } = {}) =>
      follow(installing.run({ id, ...accepted })),
    update: () => follow(updating.run({ id, whenIdle: true })),
    stopAndUpdate: () => follow(updating.run({ id, whenIdle: false, stopRuns: true })),
  };
}

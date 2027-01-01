import { useState } from 'react';
import { errorCode, runCommand, type HostView } from '@/services';
import { connectHost } from '../lib/questions';

/** Connects and disconnects one host. What it asks first is on the screen by itself. */
export function useHostLink({ id }: Pick<HostView, 'id'>) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  // The row says what the connection reports. This is for what never became a state of it.
  const run = async (work: () => Promise<string | undefined>) => {
    setPending(true);
    setError(undefined);
    setError(await work());
    setPending(false);
  };
  const disconnect = () =>
    runCommand('hosts.disconnect', { id: id as `hst_${string}` }).then(
      () => undefined,
      (cause: unknown) => errorCode(cause) ?? 'core.internal',
    );
  return {
    pending,
    error,
    connect: () => void run(() => connectHost(id)),
    disconnect: () => void run(disconnect),
  };
}

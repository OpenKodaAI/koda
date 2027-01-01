import { useEffect, useState } from 'react';
import { toKodaError, type KodaError } from '@koda/contracts/errors';
import type { SystemInfo } from '@koda/contracts/rpc';
import { coreClient } from './transport';

export type CoreInfoState =
  | { status: 'unavailable' }
  | { status: 'loading' }
  | { status: 'ready'; info: SystemInfo }
  | { status: 'error'; error: KodaError };

/**
 * `system.info` from the Core. `unavailable` in the browser build (no Core); otherwise loads on
 * mount. The first real call path from the UI to the Core (M0 walking skeleton).
 */
export function useCoreInfo(): CoreInfoState {
  const client = coreClient();
  const [state, setState] = useState<CoreInfoState>(
    client ? { status: 'loading' } : { status: 'unavailable' },
  );

  useEffect(() => {
    if (!client) return;
    let current = true;
    client.system.info({}).then(
      (info) => current && setState({ status: 'ready', info }),
      (error: unknown) => current && setState({ status: 'error', error: toKodaError(error) }),
    );
    return () => {
      current = false;
    };
  }, [client]);

  return state;
}

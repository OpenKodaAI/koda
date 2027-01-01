import { useCommand, type QueryResult } from '@/services';
export interface EndInputGrant {
  run: (input: { terminalId: string; deviceId?: string }) => Promise<{ ended: number } | undefined>;
  state: string;
  error: QueryResult<unknown>['error'];
}
/** "Stop remote input": no device can type into the terminal until it asks again (L24 §3.4). */
export function useEndInputGrant(): EndInputGrant {
  const { run, state, error } = useCommand('remote.endInputGrant');
  return {
    run: ({ terminalId, deviceId }) =>
      run({
        terminalId: terminalId as `trm_${string}`,
        ...(deviceId ? { deviceId: deviceId as `dev_${string}` } : {}),
      }),
    state,
    error,
  };
}

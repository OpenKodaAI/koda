import { useCallback } from 'react';
import { useCommand, useQuery, type InputOf } from '@/services';
import { useSettingsStore } from '../lib/settings-store';

export type RemoteChange = Omit<InputOf<'remote.configure'>, 'idempotencyKey'>;

/** The way in and its changes. A change that the Core refuses leaves everything as it was. */
export function useRemote() {
  const query = useQuery('remote.status', {});
  const { run, error, state } = useCommand('remote.configure');
  const markSaved = useSettingsStore((store) => store.markSaved);
  const configure = useCallback(
    async (rowId: string, change: RemoteChange) => {
      const saved = (await run(change)) !== undefined;
      if (saved) markSaved(rowId);
      return saved;
    },
    [run, markSaved],
  );
  return { query, configure, error, pending: state === 'pending' };
}
export type Remote = ReturnType<typeof useRemote>;

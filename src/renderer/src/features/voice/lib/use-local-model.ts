import { useCommand, useDataLayer, useQuery } from '@/services';

/** The speech model of the computer (L14 §5.5.1): where it stands, and what may be done with it. */
export function useLocalModel(enabled = true) {
  const atComputer = useDataLayer().target !== 'pwa';
  const query = useQuery('voice.setup', {}, { enabled });
  // `LocalModelProgress` says what failed, where the person is.
  const download = useCommand('voice.downloadModel', { failNotice: false });
  const remove = useCommand('voice.removeModel', { failNotice: false });
  const model = query.data?.local;
  return {
    query,
    model,
    /** From 0 to 1, while it is on its way. */
    progress:
      model?.state === 'downloading' ? model.received / Math.max(1, model.bytes) : undefined,
    /** A download and its end are the choice of who sits at the computer. */
    atComputer,
    pending: download.state === 'pending' || remove.state === 'pending',
    failed: download.state === 'error' || remove.state === 'error',
    download: () => void download.run({}),
    remove: () => remove.run({}),
  };
}
export type LocalModel = ReturnType<typeof useLocalModel>;

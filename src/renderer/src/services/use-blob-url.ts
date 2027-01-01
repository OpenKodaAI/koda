import { useEffect, useState } from 'react';
import { useConnection, useDataLayer } from './data/hooks';
import { parseBlobRef, resolveBlobUrl } from './transfer-urls';

type BlobUrlState =
  { status: 'idle' | 'loading' | 'error'; url?: undefined } | { status: 'ready'; url: string };
/** Object URLs are pooled per data layer. Changing the request hides stale bytes immediately. */
export function useBlobUrl(ref?: string | null): BlobUrlState {
  const layer = useDataLayer();
  const { state } = useConnection();
  const blocked = state === 'locked' || state === 'unpaired';
  const access = layer.blobAccess.signal;
  const [loaded, setLoaded] = useState<{
    source: string;
    access: AbortSignal;
    result: BlobUrlState;
    layer: typeof layer;
  }>();
  useEffect(() => {
    if (!ref || blocked) return;
    const controller = new AbortController();
    const { signal } = controller;
    void Promise.resolve()
      .then(() => resolveBlobUrl(layer, parseBlobRef(ref), { signal }))
      .then(
        ({ url }) => {
          if (!signal.aborted)
            setLoaded({ source: ref, layer, access, result: { status: 'ready', url } });
        },
        () => {
          if (!signal.aborted)
            setLoaded({ source: ref, layer, access, result: { status: 'error' } });
        },
      );
    return () => controller.abort();
  }, [layer, ref, access, blocked]);
  if (!ref) return { status: 'idle' };
  if (blocked) return { status: 'error' };
  if (loaded?.source === ref && loaded.layer === layer && loaded.access === access)
    return loaded.result;
  return { status: 'loading' };
}

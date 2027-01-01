import { inBackground, KodaError } from '../kernel';
import { cached, installAssets } from './assets';
import { MODEL_BYTES, type AssetSet } from './models';
import type { EmbeddingDeps } from './runtime-ports';
import { consent, notify } from './spaces';

interface Progress {
  bytes: number;
  received: number;
  ready: boolean;
  downloading: boolean;
  error?: 'embedding.integrity' | 'embedding.download_failed';
}
const start = (kind: AssetSet): Progress => ({
  bytes: MODEL_BYTES[kind],
  received: 0,
  ready: false,
  downloading: false,
});
export const ocrConsent = 'ocr.downloadAccepted';

export function downloads(d: EmbeddingDeps, wake: () => void) {
  const assets = { e5: start('e5'), ocr: start('ocr') };
  function allowed(kind: AssetSet) {
    return kind === 'ocr' ? d.meta.get(ocrConsent) === true : d.settings.get(consent) === true;
  }
  function slot(kind: AssetSet) {
    let controller: AbortController | undefined;
    let current: Promise<void> | undefined;
    let cancel: (() => void) | undefined;
    let delay = 60000;
    const progress = assets[kind];
    function update() {
      inBackground(d.logger, 'the progress of a download', () => d.db.write((tx) => notify(d, tx)));
    }
    function run(): Promise<void> {
      if (current) return current;
      cancel?.();
      if (!allowed(kind) || progress.ready) return Promise.resolve();
      const { signal } = (controller = new AbortController());
      delete progress.error;
      progress.downloading = true;
      progress.received = 0;
      current = installAssets(
        d.cacheDir,
        kind,
        async (url, bytes, s) => {
          if (!allowed(kind)) throw new KodaError('embedding.download_failed');
          return d.download(url, bytes, s);
        },
        signal,
        (received) => {
          progress.received = received;
          update();
        },
      )
        .then(() => {
          if (signal.aborted) return;
          progress.ready = true;
          progress.received = progress.bytes;
          delay = 60000;
          wake();
        })
        .catch((err: unknown) => {
          if (signal.aborted) return;
          progress.error =
            err instanceof KodaError && err.code === 'embedding.integrity'
              ? err.code
              : 'embedding.download_failed';
          cancel = d.clock.setTimer(delay, () => {
            void run();
          });
          delay = Math.min(3600000, delay * 2);
        })
        .finally(() => {
          progress.downloading = false;
          current = undefined;
          if (!signal.aborted) update();
        });
      return current;
    }
    return {
      run,
      async restore() {
        if (!allowed(kind)) return;
        progress.ready = await cached(d.cacheDir, kind);
        progress.received = progress.ready ? progress.bytes : 0;
      },
      stop() {
        cancel?.();
        controller?.abort();
        return current;
      },
    };
  }
  const e5 = slot('e5'),
    ocr = slot('ocr');
  return {
    e5,
    ocr,
    allowed,
    snapshot: () => ({ e5: { ...assets.e5 }, ocr: { ...assets.ocr } }),
    ready: (kind: AssetSet) => assets[kind].ready && allowed(kind),
    async close() {
      await Promise.all([e5.stop(), ocr.stop()]);
    },
  };
}

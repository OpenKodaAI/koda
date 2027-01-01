import { MessageChannel } from 'node:worker_threads';
import { FRAME_BOOTSTRAP } from '@koda/contracts/security/frame-csp';
import { KodaError } from '../kernel';
import { entryData } from './frame-store';
import { validName } from './frame-asset';
import { createPreviewWorker } from './preview';
import { MAX_INLINE_DOCUMENT, MAX_INLINE_FILE } from './preview-task';
import type { ArtifactSnapshot, FrameDeps, FrameFile } from './ports';

const limit = MAX_INLINE_DOCUMENT - Buffer.byteLength('<script>' + FRAME_BOOTSTRAP + '</script>');

export function inliner(deps: FrameDeps) {
  const worker = createPreviewWorker(deps);
  async function inline(source: ArtifactSnapshot) {
    const bytes = await entryData(deps, source, limit);
    const files = new Map<string, FrameFile>();
    for await (const file of source.files()) {
      if (validName(file.name) && file.size <= MAX_INLINE_FILE) files.set(file.name, file);
    }
    source.check();
    const { port1, port2 } = new MessageChannel();
    let pending = false;
    let reads = 0;
    let failed = false;
    port1.on('message', (query: unknown) => {
      const name = typeof query === 'string' && validName(query) ? query : undefined;
      const file = name ? files.get(name) : undefined;
      if (!file || pending || ++reads > 2000) {
        port1.postMessage(null);
        return;
      }
      pending = true;
      void file.read(MAX_INLINE_FILE).then(
        (data) => {
          pending = false;
          port1.postMessage(data);
        },
        () => {
          pending = false;
          failed = true;
          port1.postMessage(null);
        },
      );
    });
    try {
      const result = await worker.inline({ type: 'page-inline', bytes, port: port2, limit });
      if (failed || !result || Buffer.byteLength(result.html) > limit)
        throw new KodaError('artifact.preview_failed');
      source.check();
      return result;
    } finally {
      port1.close();
      port2.close();
    }
  }
  return { inline, stop: worker.close };
}

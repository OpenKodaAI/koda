import { rm } from 'node:fs/promises';
import type { BrowserBuild } from '@koda/contracts/browser-builds';
import type { PinnedDownload } from '../../egress-proxy';
import { KodaError, type Clock } from '../../kernel';
import { NotWritten, saveChecked } from './install-files';

export type InstallFailure = 'download' | 'checksum' | 'unpack' | 'launch' | 'unavailable';

/** The reason of a step that failed, until the installer turns it into a catalogued error. */
export class StepFailed extends Error {
  constructor(readonly reason: InstallFailure) {
    super(reason);
  }
}

interface Fetch {
  download: PinnedDownload;
  clock: Clock;
  build: BrowserBuild;
  path: string;
  signal: AbortSignal;
  onBytes(done: number): void;
}

/** The waits after the first three rounds without an answer (L23 §7). */
const RETRY_MS = [2_000, 8_000, 30_000] as const;

function pause(clock: Clock, ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const over = () => {
      cancel();
      reject(new KodaError('rpc.cancelled'));
    };
    const cancel = clock.setTimer(ms, () => {
      signal.removeEventListener('abort', over);
      resolve();
    });
    if (signal.aborted) over();
    else signal.addEventListener('abort', over, { once: true });
  });
}

/** False when neither server gave the whole file. */
async function tryServers(from: Fetch) {
  const { build, path, signal } = from;
  for (const url of [build.url, build.mirrorUrl]) {
    let source: Awaited<ReturnType<PinnedDownload>> | undefined;
    try {
      source = await from.download(url, signal);
      const right = await saveChecked({
        body: source.body,
        path,
        build,
        signal,
        onBytes: from.onBytes,
      });
      if (right) return true;
      throw new StepFailed('checksum');
    } catch (error) {
      // Only a server that does not answer makes another try useful. A wrong file ends it.
      if (error instanceof StepFailed || signal.aborted) throw error;
      if (error instanceof NotWritten) throw new StepFailed('download');
      await rm(path, { force: true });
    } finally {
      await source?.close();
    }
  }
  return false;
}

/** Saves the pinned archive. Rejects with `StepFailed`, or with anything after an abort. */
export async function fetchArchive(from: Fetch): Promise<void> {
  for (const wait of [...RETRY_MS, null]) {
    if (await tryServers(from)) return;
    if (wait !== null) await pause(from.clock, wait, from.signal);
  }
  throw new StepFailed('download');
}

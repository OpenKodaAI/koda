import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { parseBridgeResult, type BridgeResult } from '@koda/contracts/host-bridge';
import type { MainClock } from '../crash-history';

type LegacyResult = BridgeResult<'legacy.readUiSettings'>;
const DEADLINE_MS = 2_000;

export function readLegacySettings(profile: string, clock: MainClock): Promise<LegacyResult> {
  return new Promise<LegacyResult>((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(join(import.meta.dirname, 'legacy-settings.js'), {
        workerData: profile,
        env: {},
        execArgv: [],
        stdout: true,
        stderr: true,
        resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 16 },
      });
    } catch {
      resolve(null);
      return;
    }
    const stop = clock.setTimer(DEADLINE_MS, () => finish(null));
    let done = false;
    function finish(value: LegacyResult) {
      if (done) return;
      done = true;
      stop();
      void worker.terminate().catch(() => {});
      resolve(value);
    }
    worker.once('message', (value: unknown) => {
      const parsed = parseBridgeResult('core-to-main', 'legacy.readUiSettings', value);
      finish(parsed.success ? parsed.data : null);
    });
    worker.once('error', () => finish(null));
    worker.once('exit', () => finish(null));
  });
}

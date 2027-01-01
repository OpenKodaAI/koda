import { Worker } from 'node:worker_threads';
import * as z from 'zod';
import { workerEntry, KodaError } from '../kernel';
import { resolvers } from './owner-queries';
import type { BlobOwnerKind } from '../storage';
import type { UploadStore } from './resources';

const entry = workerEntry(import.meta.url, 'reconcile-worker.ts', 'upload-reconcile.js');
const batch = z.strictObject({ kind: z.string(), rows: z.array(z.unknown()).min(1).max(500) });
type Apply = (kind: BlobOwnerKind, rows: unknown[]) => Promise<void>;

// The read-only worker cannot write refs. It waits for the single writer after each batch,
// bounding both the message queue and memory even when a large import must be repaired.
// A quit waits for the thread, so `stopped` ends the scan after the query that runs.
export async function scanRefs(deps: UploadStore, apply: Apply, stopped?: AbortSignal) {
  if (stopped?.aborted) throw new KodaError('rpc.cancelled');
  const worker = new Worker(deps.reconcileWorkerPath ?? entry, {
    workerData: deps.db.conn.name,
    env: {},
    execArgv: [],
    stdout: true,
    stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: 128 },
  });
  worker.stdout.resume();
  worker.stderr.resume();
  const stop = () => worker.postMessage('stop');
  stopped?.addEventListener('abort', stop, { once: true });
  let applied: Promise<void> | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = () =>
        reject(new KodaError(stopped?.aborted ? 'rpc.cancelled' : 'core.internal'));
      worker.once('error', fail);
      worker.once('exit', fail);
      worker.on('message', (data: unknown) => {
        if (data === 'done') return resolve();
        const change = batch.safeParse(data);
        if (!change.success) return fail();
        const known = resolvers.find((r) => r.kind === change.data.kind);
        if (!known) return fail();
        applied = apply(known.kind, change.data.rows);
        void applied.then(() => worker.postMessage('next'), reject);
      });
    });
  } finally {
    stopped?.removeEventListener('abort', stop);
    // The caller closes the database next.
    await applied?.catch(() => undefined);
    await worker.terminate();
  }
}

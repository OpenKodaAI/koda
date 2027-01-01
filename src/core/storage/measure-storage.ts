import { Worker } from 'node:worker_threads';
import * as z from 'zod';
import { AgentStorageSchema } from '@koda/contracts/entities/agent-import';
import { workerEntry, KodaError } from '../kernel';

interface Measurement {
  agentId: string;
  outputDir: string;
}
const reply = z.array(AgentStorageSchema.shape.breakdown.nullable());

const entry = workerEntry(import.meta.url, 'storage-recount.ts', 'storage-recount.js');

export async function measureStorage(
  dbFile: string,
  agents: readonly Measurement[],
  signal?: AbortSignal,
): Promise<z.infer<typeof reply>> {
  if (signal?.aborted) throw new KodaError('rpc.cancelled');
  try {
    const worker = new Worker(entry, {
      workerData: { dbFile, agents },
      execArgv: entry.pathname.endsWith('.ts') ? ['--experimental-strip-types'] : [],
      env: {},
      resourceLimits: { maxOldGenerationSizeMb: 96 },
    });
    // Terminating a worker during native SQLite initialization can abort the parent.
    const abort = () => worker.postMessage('stop');
    signal?.addEventListener('abort', abort, { once: true });
    try {
      // Wait for exit so no read connection survives a wipe, replacement or shutdown.
      const response = await new Promise<unknown>((resolve) => {
        let value: unknown;
        worker.once('error', () => {
          value = undefined;
        });
        worker.once('message', (result: unknown) => {
          value = result;
        });
        worker.once('exit', (code) => resolve(code === 0 ? value : undefined));
      });
      if (signal?.aborted) throw new KodaError('rpc.cancelled');
      return reply.length(agents.length).parse(response);
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  } catch {
    throw new KodaError(signal?.aborted ? 'rpc.cancelled' : 'storage.dir_unavailable');
  }
}

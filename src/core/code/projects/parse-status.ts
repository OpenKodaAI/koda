import { Worker } from 'node:worker_threads';
import * as z from 'zod';
import { SourceControlStateSchema } from '@koda/contracts/entities/code';
import { KodaError, workerEntry, type Clock } from '../../kernel';
import { numstat, porcelain } from './porcelain';

const entry = workerEntry(import.meta.url, 'status-worker.ts', 'status-worker.js');
const stat = z.strictObject({ added: z.int().nonnegative(), removed: z.int().nonnegative() });
const stats = z.array(z.tuple([z.string(), stat]));
const status = SourceControlStateSchema.pick({ ahead: true, behind: true }).extend({
  changes: z.array(SourceControlStateSchema.shape.changes.element),
  head: z.string(),
  branch: z.string(),
  upstream: z.boolean(),
  ignored: z.array(z.string()),
});

function large(data: string) {
  if (data.length > 256 * 1024 && Buffer.byteLength(data) > 1024 * 1024) return true;
  let at = -1;
  for (let i = 0; i <= 2000; i++) {
    at = data.indexOf('\0', at + 1);
    if (at < 0) return false;
  }
  return true;
}

async function parse<T>(
  kind: 'status' | 'numstat',
  clock: Clock,
  data: string,
  signal: AbortSignal | undefined,
  inline: (data: string) => T,
  schema: z.ZodType<T>,
  path: URL,
) {
  if (signal?.aborted) throw new KodaError('rpc.cancelled');
  let worker: Worker | undefined;
  try {
    if (!large(data)) return schema.parse(inline(data));
    const w = new Worker(path, {
      env: {},
      execArgv: [],
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 512, stackSizeMb: 4 },
    });
    worker = w;
    w.stdout.resume();
    w.stderr.resume();
    return await new Promise<T>((resolve, reject) => {
      const cancel = clock.setTimer(15000, timeout);
      function clear() {
        cancel();
        signal?.removeEventListener('abort', fail);
        w.off('message', done);
        w.off('exit', fail);
      }
      function timeout() {
        clear();
        reject(new KodaError('rpc.timeout'));
      }
      function fail() {
        clear();
        reject(new KodaError(signal?.aborted ? 'rpc.cancelled' : 'core.internal'));
      }
      function done(message: unknown) {
        clear();
        const result = schema.safeParse(message);
        if (result.success) resolve(result.data);
        else fail();
      }
      w.once('error', fail);
      w.once('exit', fail);
      w.once('message', done);
      signal?.addEventListener('abort', fail, { once: true });
      try {
        w.postMessage({ kind, data });
      } catch {
        fail();
      }
    });
  } catch (e) {
    if (e instanceof KodaError) throw e;
    throw new KodaError('core.internal');
  } finally {
    await worker?.terminate();
  }
}
export const parseStatus = (clock: Clock, data: string, signal?: AbortSignal, path = entry) =>
  parse('status', clock, data, signal, porcelain, status, path);
export const parseStats = (clock: Clock, data: string, signal?: AbortSignal, path = entry) =>
  parse('numstat', clock, data, signal, numstat, stats, path);

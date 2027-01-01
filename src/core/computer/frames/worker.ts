import { parentPort } from 'node:worker_threads';
import { encode } from './encode.ts';
import { EncodeTask } from './messages.ts';

/** The entry `frame-worker` of the build. */
parentPort?.on('message', async (message: unknown) => {
  try {
    const value = await encode(EncodeTask.parse(message));
    parentPort?.postMessage({ ok: true, value });
  } catch {
    parentPort?.postMessage({ ok: false });
  }
});

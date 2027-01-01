import * as z from 'zod';
import { MODULE_CHECKS, runCheck } from './smoke/modules';

/**
 * A process of the smoke run (L29 §5.7), started by `src/main/smoke`. It loads what the Core and its
 * workers load. A library that ends the process names itself: main knows which check was on.
 */
interface Parent {
  on(event: 'message', listen: (event: { data: unknown }) => void): void;
  postMessage(message: unknown): void;
}
const Start = z.strictObject({ type: z.literal('modules'), folder: z.string().min(1).max(4096) });
const parent = (process as unknown as { parentPort?: Parent }).parentPort;
if (!parent) process.exit(2);

async function run(folder: string, tell: (message: unknown) => void): Promise<void> {
  for (const check of MODULE_CHECKS) {
    tell({ type: 'start', name: check.name });
    tell({ type: 'end', name: check.name, ...(await runCheck(check, folder)) });
  }
  tell({ type: 'done' });
}

parent.on('message', ({ data }) => {
  void run(Start.parse(data).folder, (message) => parent.postMessage(message));
});

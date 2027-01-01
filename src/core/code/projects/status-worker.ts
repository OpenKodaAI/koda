import { parentPort } from 'node:worker_threads';
import { Request, porcelain, numstat } from './porcelain.ts';

parentPort?.once('message', (input: unknown) => {
  const { kind, data } = Request.parse(input);
  parentPort?.postMessage(kind === 'status' ? porcelain(data) : numstat(data));
});

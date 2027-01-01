/* global process -- a Node script; the lint config gives Node globals to TypeScript files only */
/**
 * Starts the built Core of the desktop app in a plain Node process: `parentPort` is the IPC channel
 * of `child_process.fork`. The start of a process, the modules and the database are the real ones.
 */
import { pathToFileURL } from 'node:url';

const [entry, ...args] = process.argv.slice(2);
process.argv.splice(2, Infinity, ...args);
process.parentPort = {
  on: (_name, listener) => process.on('message', (data) => listener({ data, ports: [] })),
  postMessage: (message) => process.send(message),
};
await import(pathToFileURL(entry).href);

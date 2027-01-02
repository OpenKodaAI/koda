import { createRequire } from 'node:module';

/**
 * A process that lives for one question: does macOS let a Koda that starts now see the screen? A
 * process keeps the answer that it got first, so main cannot ask for itself (`addon.ts`).
 */
const [, , file = ''] = process.argv;
let allowed = false;
try {
  const addon = createRequire(import.meta.url)(file) as { screen?: () => unknown };
  allowed = addon.screen?.() === true;
} catch {
  // Not allowed, as far as anybody knows.
}
process.parentPort.postMessage({ allowed });

/**
 * CI runners (the Windows one above all) are several times slower than a desk machine. The limit
 * bounds a hang; no test waits on it. The default of Vitest, 5 s, failed tests on the computer of a
 * contributor that start two Cores or ask each vendor something.
 */
const LIMIT = process.env['CI'] ? (process.platform === 'linux' ? 30_000 : 60_000) : 20_000;

/**
 * For what waits inside a test and gives up after one second by itself. It is less than the limit, so
 * that what did not happen has a name.
 */
export const PATIENCE = process.env['CI'] ? LIMIT / 2 : undefined;

export const limits = {
  ...{ testTimeout: LIMIT, hookTimeout: LIMIT },
  ...(PATIENCE === undefined ? {} : { expect: { poll: { timeout: PATIENCE } } }),
};

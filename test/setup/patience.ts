/**
 * CI runners (the Windows one above all) are several times slower than a desk machine, and the
 * 5 s default has failed tests there that only derive a key or boot a Core. The limit bounds a
 * hang; no test waits on it. Locally the defaults stay, so a slow test is still noticed.
 */
const LIMIT = process.platform === 'linux' ? 30_000 : 60_000;

/**
 * For what waits inside a test and gives up after one second by itself. It is less than the limit, so
 * that what did not happen has a name.
 */
export const PATIENCE = process.env['CI'] ? LIMIT / 2 : undefined;

export const ciLimits =
  PATIENCE === undefined
    ? {}
    : { testTimeout: LIMIT, hookTimeout: LIMIT, expect: { poll: { timeout: PATIENCE } } };

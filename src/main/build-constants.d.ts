/**
 * Build constants of the main bundle (`electron.vite.config.ts` main `define`; Vitest `define`).
 * `__KODA_TEST_HOOKS__` is true only in test builds (`--mode test`) and in Vitest.
 */
declare const __KODA_TEST_HOOKS__: boolean;

/**
 * Build constants of the Core bundle (`electron.vite.config.ts` main `define`; Vitest `define`).
 * `__KODA_TEST_HOOKS__` is true only in test builds (`--mode test`) and in Vitest: the fake brand
 * and `KODA_TEST_PROVIDER_BASE` exist only then (M2 breakdown §2.6, L28 §5.3).
 */
declare const __KODA_TEST_HOOKS__: boolean;

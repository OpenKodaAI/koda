/** Build target, set by the Vite `define` in `vite.shared.ts` / `electron.vite.config.ts` (L30 §5.1). */
declare const __KODA_TARGET__: 'desktop' | 'web' | 'pwa';
/** True only in test builds (`--mode test`) and Vitest (M2 breakdown §2.6; `vite.shared.ts`). */
declare const __KODA_TEST_HOOKS__: boolean;
/** The build of the phone's app and of its Core: `KODA_BUILD_ID` (`scripts/vite-koda-pwa.ts`). */
declare const __KODA_BUILD_ID__: string;
/** The files that the service worker of the phone's app keeps. */
declare const __KODA_SHELL_FILES__: readonly string[];

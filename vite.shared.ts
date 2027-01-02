import { resolve } from 'node:path';
import rawCatalogue from './resources/catalogue/integrations.json';
import { IntegrationCatalogueSchema } from './src/contracts/integration-catalogue';
import { connectionChoices } from './src/contracts/integration-fields';

export function mockConnectionDefine(): Record<string, string> {
  const choices = connectionChoices(IntegrationCatalogueSchema.parse(rawCatalogue));
  return { __KODA_MOCK_CONNECTIONS__: JSON.stringify(choices) };
}
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import type { UserConfig } from 'vite';

/**
 * The renderer's build target (L30 §5.1), fixed at build time by the `__KODA_TARGET__` define:
 * `web` here (the web build, `dev:web`, e2e, Vitest), `pwa` with `KODA_PWA=1` (M10), `desktop` in
 * the electron-vite renderer (`electron.vite.config.ts`). Never detected at run time.
 */
export type KodaTarget = 'desktop' | 'web' | 'pwa';

export function targetDefine(target: KodaTarget): Record<string, string> {
  return {
    __KODA_TARGET__: JSON.stringify(target),
    // Only the build of the phone's app has one (`vite.web.config.ts`).
    __KODA_BUILD_ID__: JSON.stringify('dev'),
    ...(target === 'web' ? mockConnectionDefine() : { __KODA_MOCK_CONNECTIONS__: '[]' }),
  };
}

/**
 * `__KODA_TEST_HOOKS__` (M2 breakdown §2.6): true only in test builds (`--mode test`, used by
 * `test:contract:real` and `e2e:electron`) and in Vitest. With it the Core may register the `fake`
 * brand and read `KODA_TEST_PROVIDER_BASE` (L28 §5.3); a production build has it `false`, so
 * the bundler drops that code (L28 AC 12 checks the packaged bundle).
 */
export function testHooksDefine(mode: string | boolean): Record<string, string> {
  const on = mode === true || mode === 'test';
  return { __KODA_TEST_HOOKS__: JSON.stringify(on) };
}

/**
 * Whether a module does something when it loads. The bundler leaves each other one of ours out when
 * nothing uses what it exports, so an `index.ts` no longer pulls a whole feature into the code that
 * a window loads first (L27 §5.2 B19). `test/vite/side-effects.test.ts` keeps `LOADS` complete.
 */
const LOADS = /\/src\/renderer\/src\/((main|guide)\.tsx|services\/phone\/address\.ts)$/;
const OURS = /\/src\/(renderer\/src|contracts)\/.*\.(tsx?|json)$/;
export const hasSideEffects = (id: string): boolean => !OURS.test(id) || LOADS.test(id);

/** Renderer config shared by the Electron build, the web build and Vitest. */
export const rendererRoot = resolve(import.meta.dirname, 'src/renderer');

/** The app, and the small window beside the settings of macOS (`docs/spec/16-permissions.md`). */
export const rendererPages = {
  index: resolve(rendererRoot, 'index.html'),
  guide: resolve(rendererRoot, 'guide.html'),
};

export const rendererConfig: UserConfig = {
  root: rendererRoot,
  resolve: {
    alias: {
      '@koda/contracts': resolve(import.meta.dirname, 'src/contracts'),
      '@': resolve(rendererRoot, 'src'),
    },
  },
  plugins: [react(), tailwindcss()],
  define: { ...targetDefine(process.env['KODA_PWA'] ? 'pwa' : 'web'), ...testHooksDefine(false) },
  build: { rollupOptions: { treeshake: { moduleSideEffects: hasSideEffects } } },
};

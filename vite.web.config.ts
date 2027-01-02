import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { kodaAttach } from './scripts/vite-koda-attach';
import { buildIdOf, kodaPwa, pwaDefine } from './scripts/vite-koda-pwa';
import { rendererConfig, rendererPages, rendererRoot } from './vite.shared';

/**
 * Runs the renderer as a plain web app — used for UI development, e2e and screenshots. The target
 * is `web` (`__KODA_TARGET__`, from `vite.shared.ts`). `kodaAttach()` exists only in the dev
 * server: `?core=attach` reaches the `pnpm dev:core` Core (L30 §5.1 rule 2).
 *
 * With `KODA_PWA=1` (`pnpm build:pwa`) it builds the app of the phone (L30 §5.12): target `pwa`,
 * without a mock and without dev attach, for the Core and the relay to serve.
 */
const buildId = buildIdOf(process.env);
const alias = rendererConfig.resolve?.alias;

export default defineConfig(
  process.env['KODA_PWA']
    ? {
        ...rendererConfig,
        define: { ...rendererConfig.define, ...pwaDefine(buildId) },
        plugins: [
          ...(rendererConfig.plugins ?? []),
          kodaPwa({ root: rendererRoot, buildId, alias }),
        ],
        base: './',
        build: {
          ...rendererConfig.build,
          outDir: resolve(import.meta.dirname, 'out/pwa'),
          emptyOutDir: true,
        },
      }
    : {
        ...rendererConfig,
        plugins: [...(rendererConfig.plugins ?? []), kodaAttach(import.meta.dirname)],
        base: './',
        server: { port: 5173, strictPort: true },
        build: {
          ...rendererConfig.build,
          // The guide is there for its tests and its pictures: only the desktop opens it.
          rollupOptions: { ...rendererConfig.build?.rollupOptions, input: rendererPages },
          outDir: resolve(import.meta.dirname, 'dist-web'),
          emptyOutDir: true,
        },
      },
);

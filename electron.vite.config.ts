import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import { testBuildMarker } from './scripts/release-bundle';
import { rendererConfig, rendererPages, targetDefine, testHooksDefine } from './vite.shared';

const alias = { '@koda/contracts': resolve(import.meta.dirname, 'src/contracts') };

export default defineConfig(({ command, mode }) => ({
  main: {
    resolve: { alias },
    // The Core is in this bundle; `--mode test` turns its test hooks on (vite.shared.ts).
    define: {
      ...testHooksDefine(mode),
      __KODA_DEVELOPMENT_NODE__: JSON.stringify(
        command === 'serve' || mode === 'test' ? process.execPath : null,
      ),
    },
    // Test-mode bundles carry a marker that `pnpm package` refuses (scripts/release-bundle.ts).
    plugins: [testBuildMarker(mode)],
    build: {
      rollupOptions: {
        input: {
          'legacy-settings': resolve(import.meta.dirname, 'src/main/legacy/worker.ts'),
          index: resolve(import.meta.dirname, 'src/main/index.ts'),
          // The Core, forked by main as a utilityProcess (L01 §9) and run headless by Node.
          core: resolve(import.meta.dirname, 'src/core/host/electron-entry.ts'),
          'embedder-worker': resolve(import.meta.dirname, 'src/core/memory/embedder-worker.ts'),
          // The speech model of this computer (L14 §5.5.1).
          'speech-worker': resolve(import.meta.dirname, 'src/core/speech/worker.ts'),
          'storage-recount': resolve(import.meta.dirname, 'src/core/storage/storage-recount.ts'),
          'upload-worker': resolve(import.meta.dirname, 'src/core/uploads/worker.ts'),
          'upload-reconcile': resolve(import.meta.dirname, 'src/core/uploads/reconcile-worker.ts'),
          'audio-demux': resolve(import.meta.dirname, 'src/core/uploads/audio-demux.ts'),
          'ingest-worker': resolve(import.meta.dirname, 'src/core/knowledge/ingest-worker.ts'),
          'artifact-preview': resolve(import.meta.dirname, 'src/core/artifacts/preview-worker.ts'),
          'status-worker': resolve(import.meta.dirname, 'src/core/code/projects/status-worker.ts'),
          'frame-worker': resolve(import.meta.dirname, 'src/core/computer/frames/worker.ts'),
          'reader-entry': resolve(import.meta.dirname, 'src/core/api/compose/reader-entry.ts'),
          'pty-host': resolve(import.meta.dirname, 'src/core/host/pty-entry.ts'),
          // Loads the native modules of a packed app in `--smoke` (L29 §5.7).
          'smoke-modules': resolve(import.meta.dirname, 'src/core/host/smoke-entry.ts'),
          // The process that moves the pointer (L23 §5.4, ADR 0192).
          'computer-driver': resolve(import.meta.dirname, 'src/driver/entry.ts'),
          // Asks macOS anew for the permission to see the screen (L26 §5.14).
          'screen-check': resolve(import.meta.dirname, 'src/main/permissions/screen-entry.ts'),
          'koda-hook': resolve(import.meta.dirname, 'src/core/host/runtime-helper-entry.ts'),
          'core-cli': resolve(import.meta.dirname, 'src/core/host/node-entry.ts'),
        },
      },
    },
  },
  preload: {
    resolve: { alias },
    plugins: [testBuildMarker(mode)],
    // Sandboxed preloads must be CommonJS (spike S2 §E).
    build: {
      // A sandboxed preload cannot load a second file or a package, so each one holds all it needs.
      isolatedEntries: true,
      externalizeDeps: false,
      rollupOptions: {
        input: {
          index: resolve(import.meta.dirname, 'src/preload/index.ts'),
          'computer-indicator': resolve(import.meta.dirname, 'src/preload/computer-indicator.ts'),
          'computer-panel': resolve(import.meta.dirname, 'src/preload/computer-panel.ts'),
          'permission-guide': resolve(import.meta.dirname, 'src/preload/permission-guide.ts'),
        },
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  // The desktop target: the mock Core and its sentinel are dropped from this bundle (L30 §5.1).
  renderer: {
    ...rendererConfig,
    plugins: [...(rendererConfig.plugins ?? []), testBuildMarker(mode)],
    define: { ...targetDefine('desktop'), ...testHooksDefine(mode) },
    // electron-vite leaves it off. Unminified code is twice as much to read at each start.
    build: {
      ...rendererConfig.build,
      minify: true,
      rollupOptions: { ...rendererConfig.build?.rollupOptions, input: rendererPages },
    },
  },
}));

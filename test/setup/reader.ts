import { resolve } from 'node:path';
import { build } from 'vite';

// Worker threads don't run under Vitest's module transformer. Compile the real reader once
// so the production aliases, native SQLite bindings and structured clone all participate.
export async function setup() {
  const root = resolve(import.meta.dirname, '../..');
  await build({
    root,
    configFile: false,
    publicDir: false,
    logLevel: 'error',
    resolve: { alias: { '@koda/contracts': resolve(root, 'src/contracts') } },
    define: { __KODA_TEST_HOOKS__: 'true' },
    build: {
      ssr: resolve(root, 'src/core/memory/embedder-worker.ts'),
      outDir: resolve(root, 'out/test-readers'),
      emptyOutDir: false,
      rollupOptions: { output: { entryFileNames: '[name].mjs' } },
    },
  });
}

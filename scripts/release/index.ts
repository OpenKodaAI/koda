/**
 * The steps of a release (L29 §5.7). The workflows in `.github/workflows` call nothing else for them,
 * and one test runs all steps in the order of the workflows without a network. `main.ts` lists them.
 *
 *   node --experimental-strip-types scripts/release/index.ts <step> [<word> …]
 */
import { join } from 'node:path';
import { runnerImport } from 'vite';
import type * as Main from './main.ts';

const { module } = await runnerImport<typeof Main>(join(import.meta.dirname, 'main.ts'), {
  // The updater of the app names the contracts this way, and a release reads its feeds with it.
  resolve: { alias: { '@koda/contracts': join(import.meta.dirname, '../../src/contracts') } },
});
await module.main(process.argv.slice(2), module.real());

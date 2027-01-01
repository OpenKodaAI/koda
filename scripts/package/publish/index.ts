/**
 * The steps of a release that are about files of others and about the whole (L29 §5.7).
 *
 *   index.ts fetch <folder>       runtimes and browsers into the folder, and their pins with the
 *                                 addresses of this release into `resources/`. Before `pnpm build`,
 *                                 because the Core has the pins of the runtimes inside.
 *   index.ts check <folder>       the folder against a build manifest in it
 *   index.ts node-pins            the pins of `scripts/host-bundle/node.json` against the signed lists
 *
 * `KODA_RELEASE_BASE_URL` is the address of the release that will carry the files.
 */
import { join } from 'node:path';
import { runnerImport } from 'vite';
import type * as Main from './main.ts';

// The contracts name their imports without an ending, which only a bundler can follow.
const { module } = await runnerImport<typeof Main>(join(import.meta.dirname, 'main.ts'));
await module.main(process.argv.slice(2));

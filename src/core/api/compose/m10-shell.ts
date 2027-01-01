import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resourceDirs } from '../../catalogue';
import type { RemoteShell } from '../../remote';

/**
 * The app of the phone as it came with this build (L24 §5.8, L30 §5.12): the folder `pwa` of the
 * resources, or `out/pwa` next to the bundle that a developer built. It is read once, when the first
 * phone asks, so a request never reaches the disk.
 */

/** The types of `packages/relay/src/shell.ts`: both serve the same files. */
const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};
const START = 'index.html';

export function shellFolder(resourcesDir: string | undefined, from = import.meta.url) {
  // The bundler puts this module in `out/main` or in `out/main/chunks`.
  const beside = ['../pwa', '../../pwa'].map((at) => join(dirname(fileURLToPath(from)), at));
  const folders = (resourcesDir ? [resourcesDir] : resourceDirs(from)).map((dir) =>
    join(dir, 'pwa'),
  );
  return [...folders, ...(resourcesDir ? [] : beside)].find((dir) => existsSync(join(dir, START)));
}

/** Without a folder every address is 404: a build of a developer has no app of the phone. */
export function readShell(folder: string | undefined): RemoteShell {
  if (folder === undefined) return { file: () => undefined };
  let files: Map<string, { bytes: Uint8Array; type: string }> | undefined;
  const load = () =>
    new Map(
      readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => {
          const path = join(entry.parentPath, entry.name);
          const type = TYPES[extname(entry.name)] ?? 'application/octet-stream';
          const name = relative(folder, path).split(sep).join('/');
          return [`/${name}`, { bytes: readFileSync(path), type }] as const;
        }),
    );
  return {
    file(path) {
      files ??= load();
      return files.get(path === '/' || path === '/pair' ? `/${START}` : path);
    },
  };
}

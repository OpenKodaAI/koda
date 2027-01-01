/**
 * What the `portable` bundle has in place of Node and of native modules (R5285): the SQLite inside
 * Node behind better-sqlite3, and the host's `script` behind node-pty. The sources are TypeScript.
 * The types are blanked out here, because Node does not do that inside `node_modules`.
 */
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import type { Entry } from './archive.ts';

const PLACES = {
  'better-sqlite3/lib/portable/': ['codes', 'database', 'sql', 'statement', 'values'],
  'node-pty/lib/portable/': ['pty'],
};
const packages = 'app/node_modules/';

/** One source as the module that Node loads. */
export function compiled(name: string): string {
  const source = readFileSync(join(import.meta.dirname, 'portable', name + '.ts'), 'utf8');
  return stripTypeScriptTypes(source, { mode: 'strip' })
    .replaceAll(/(from '\.\/[\w-]+)\.ts'/g, "$1.mjs'")
    .replaceAll(/[ \t]+$/gm, '');
}

export function portableEntries(): Entry[] {
  const entry = (path: string, text: string): Entry => ({
    path: packages + path,
    data: Buffer.from(text),
    executable: false,
  });
  return [
    ...Object.entries(PLACES).flatMap(([folder, names]) =>
      names.map((name) => entry(`${folder}${name}.mjs`, compiled(name))),
    ),
    entry(
      'better-sqlite3/lib/binding.js',
      "'use strict';\nconst { addon } = require('./portable/database.mjs');\nexports.getBinding = () => addon;\n",
    ),
    entry(
      'node-pty/lib/index.js',
      "'use strict';\nmodule.exports = require('./portable/pty.mjs');\n",
    ),
  ];
}

/**
 * The start of `koda-core`: the Node of the host, if it is one that this bundle was made for. The
 * version alone is not enough, because `serialize` came in a later 24.
 */
export const PORTABLE_CHECK = [
  'node=$(command -v "${KODA_NODE:-node}") || node=',
  'ok=\'process.exit(process.versions.node.startsWith("24.") && "serialize" in require("node:sqlite").DatabaseSync.prototype ? 0 : 1)\'',
  'if [ -z "$node" ] || ! "$node" --no-warnings -e "$ok" >/dev/null 2>&1; then',
  '  echo "koda-core: this bundle needs a newer Node 24 on the PATH." >&2',
  '  exit 69',
  'fi',
];

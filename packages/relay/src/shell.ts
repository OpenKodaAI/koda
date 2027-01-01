import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { extname, join } from 'node:path';

/**
 * The app of the phone, as it came with this release of the relay (L24 §5.8, R51). It is read once,
 * at the start, and only what the list names with its hash. No Core can add to it.
 */
export interface Shell {
  /** `path` is the one inside a room, with its first slash. */
  file(path: string): { bytes: Buffer; type: string } | undefined;
  readonly files: number;
}

/** The list next to the files: `{ "files": { "assets/app.js": "<sha-256 in hex>" } }`. */
export const SHELL_LIST = 'shell.json';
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
const NAME = /^(?:[\w@-][\w.@-]*\/)*[\w@-][\w.@-]*$/;

function listOf(text: string): [string, string][] {
  const value: unknown = JSON.parse(text);
  const files =
    typeof value === 'object' && value !== null && 'files' in value ? value.files : undefined;
  if (typeof files !== 'object' || files === null) throw new Error('shell list');
  return Object.entries(files).map(([name, hash]: [string, unknown]) => {
    if (!NAME.test(name) || typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash))
      throw new Error('shell list');
    return [name, hash];
  });
}

/** Throws when a file is missing or is not the one of the release. */
export function loadShell(folder: string): Shell {
  const files = new Map<string, { bytes: Buffer; type: string }>();
  for (const [name, hash] of listOf(readFileSync(join(folder, SHELL_LIST), 'utf8'))) {
    const bytes = readFileSync(join(folder, name));
    if (createHash('sha256').update(bytes).digest('hex') !== hash)
      throw new Error(`shell file ${name}`);
    files.set(`/${name}`, { bytes, type: TYPES[extname(name)] ?? 'application/octet-stream' });
  }
  const start = files.get('/index.html');
  if (!start) throw new Error('shell start page');
  return {
    file: (path) => (path === '/' || path === '/pair' ? start : files.get(path)),
    files: files.size,
  };
}

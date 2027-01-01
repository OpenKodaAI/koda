/* global process, console -- a Node script; the lint config gives Node globals to TypeScript files only */
// `pnpm dev:core` (L30 §5.12, L29 §5.2): runs the headless Core with dev attach for `pnpm dev:web`
// (`?core=attach`, L30 §4). Data lives in `.koda-dev-data/`, marked with `.koda-dev` so `--dev-attach`
// accepts it (L01 §5.13). Extra arguments are passed to `serve` (for example `--listen`).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = join(root, '.koda-dev-data');
const entry = join(root, 'out', 'main', 'core-cli.js');

if (!existsSync(entry)) {
  console.error(`dev-core: ${entry} is missing; run the build first`);
  process.exit(2);
}
mkdirSync(dataDir, { recursive: true, mode: 0o700 });
const marker = join(dataDir, '.koda-dev');
if (!existsSync(marker)) writeFileSync(marker, '');

const child = spawn(
  process.execPath,
  [entry, 'serve', '--dev-attach', '--data-dir', dataDir, ...process.argv.slice(2)],
  { stdio: 'inherit' },
);
// The Core drains on SIGINT/SIGTERM itself; forward them and exit with its code.
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (code, signal) => process.exit(code ?? (signal === null ? 1 : 0)));

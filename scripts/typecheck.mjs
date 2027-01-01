/* global process, console -- a Node script; the lint config gives Node globals to TypeScript files only */
/**
 * Type checks every project with the native TypeScript compiler (ADR 0195), one after the other so
 * the memory in use is that of the largest. Name projects to check only those: `web core`.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const ALL = ['node', 'web', 'core', 'relay'].filter((name) => existsSync(`tsconfig.${name}.json`));
const asked = process.argv.slice(2).filter((name) => name !== '--');
const unknown = asked.filter((name) => !ALL.includes(name));
if (unknown.length > 0) {
  console.error(`No such project: ${unknown.join(', ')}. There are ${ALL.join(', ')}.`);
  process.exit(2);
}

const require = createRequire(import.meta.url);
const compiler = require
  .resolve('typescript-native/package.json')
  .replace(/package\.json$/, 'bin/tsc');
const failed = (asked.length > 0 ? asked : ALL).filter((name) => {
  const args = [compiler, '--noEmit', '--checkers', '1', '-p', `tsconfig.${name}.json`];
  return spawnSync(process.execPath, args, { stdio: 'inherit' }).status !== 0;
});
if (failed.length > 0) {
  console.error(`Type errors in ${failed.join(', ')}.`);
  process.exit(1);
}

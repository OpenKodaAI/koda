/**
 * Counts renderer call sites per command (`runCommand('<path>'`, `useCommand('<path>'`) and keeps
 * `test/contract/behaviour.list.json` as the ten commands with the most call sites (L28 §5.4).
 *
 *   node --experimental-strip-types scripts/contract-top-commands.ts          # print the counts
 *   node --experimental-strip-types scripts/contract-top-commands.ts --write  # update the list
 *   node --experimental-strip-types scripts/contract-top-commands.ts --check  # fail if stale
 *
 * While fewer than ten commands have call sites (M1: the stores are still moving to `runCommand`),
 * the list keeps its seeded entries after the counted ones, so it always names ten commands.
 * Node built-ins only, so it runs without a build.
 */
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const RENDERER = join(ROOT, 'src/renderer/src');
const LIST = join(ROOT, 'test/contract/behaviour.list.json');
const SIZE = 10;
const CALL = /\b(?:runCommand|useCommand)\(\s*['"]([a-z][A-Za-z0-9]*(?:\.[a-z][A-Za-z0-9]*)+)['"]/g;

interface BehaviourList {
  $comment: string;
  commands: string[];
}

async function sources(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
    .filter((entry) => !/\.test\.tsx?$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));
}

export async function countCallSites(): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const file of await sources(RENDERER)) {
    if (file.includes(`${join('services', 'mock-core')}`)) continue;
    const text = await readFile(file, 'utf8');
    for (const match of text.matchAll(CALL)) {
      const path = match[1];
      if (path) counts.set(path, (counts.get(path) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * Code-unit order, the same on every machine. `localeCompare` follows the ICU collation of the
 * runner's locale, so two systems could break a tie differently and disagree on the list.
 */
export function byCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Most call sites first (ties by name), then the current list's other entries, ten in all. */
export function topCommands(counts: Map<string, number>, current: readonly string[]): string[] {
  const counted = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || byCodeUnits(a[0], b[0]))
    .map(([path]) => path);
  const rest = current.filter((path) => !counted.includes(path));
  return [...counted, ...rest].slice(0, SIZE);
}

async function main(): Promise<void> {
  const list = JSON.parse(await readFile(LIST, 'utf8')) as BehaviourList;
  const counts = await countCallSites();
  const next = topCommands(counts, list.commands);
  const mode = process.argv[2];
  if (mode === '--write') {
    await writeFile(LIST, `${JSON.stringify({ ...list, commands: next }, null, 2)}\n`);
  } else if (mode === '--check') {
    if (JSON.stringify(next) !== JSON.stringify(list.commands)) {
      console.error(`behaviour.list.json is stale; expected ${JSON.stringify(next)}`);
      process.exitCode = 1;
    }
  } else {
    for (const path of next) console.warn(`${String(counts.get(path) ?? 0).padStart(4)}  ${path}`);
  }
}

if (process.argv[1] === import.meta.filename) await main();

/**
 * What a pull request touches, so that CI leaves out the jobs that it cannot break (L29 §5.7). A path
 * that no rule knows starts everything, and so does any run that is not of a pull request: what is left
 * out here still runs on `main`.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const AREAS = ['unit', 'app', 'core', 'package', 'dependencies'] as const;
/**
 * - `unit`: something that a unit test reads.
 * - `app`: the app. Its screens, contract and speed are tried.
 * - `core`: more than the screens. macOS, Windows and the hosts are tried.
 * - `package`: what goes into an installer. All six are made and started.
 * - `dependencies`: packages of others. Their advisories are read.
 */
export type Area = (typeof AREAS)[number];

const PROSE = /^(?:[^/]+\.md|LICENSE|\.claude\/.*|docs\/(?!research\/|spec\/|testing\/).*)$/;
/** The jobs themselves: only a whole run shows that they work. */
const JOBS = /^(?:\.github\/(?:actions\/|workflows\/ci\.yml$)|scripts\/ci\/)/;
/** Documents and workflows that unit tests read. */
const READ = /^(?:docs|\.github)\//;
const SCREENS = /^(?:src\/renderer|e2e)\//;
const PACKAGED =
  /^(?:(?:helpers|patches|resources|scripts\/(?:host-bundle|package)|src\/main\/smoke)\/|scripts\/(?:helpers|zig)\.|(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|electron-builder\.config\.ts|electron\.vite\.config\.ts)$)/;
const DEPENDENCIES =
  /^(?:(?:packages\/[^/]+\/)?package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|scripts\/audit[^/]*)$/;

function areasOf(path: string): readonly Area[] {
  if (JOBS.test(path)) return AREAS;
  if (PROSE.test(path)) return [];
  if (READ.test(path)) return ['unit'];
  const areas: Area[] = ['unit', 'app'];
  if (SCREENS.test(path)) return areas;
  areas.push('core');
  if (PACKAGED.test(path)) areas.push('package');
  if (DEPENDENCIES.test(path)) areas.push('dependencies');
  return areas;
}

/** `null`: not a pull request. */
export function touched(paths: readonly string[] | null): Record<Area, boolean> {
  const found = new Set<Area>(paths === null ? AREAS : paths.flatMap(areasOf));
  return Object.fromEntries(AREAS.map((area) => [area, found.has(area)])) as Record<Area, boolean>;
}

/** The checkout of a pull request is its merge commit, and the first parent of that is the base. */
function changedPaths(): string[] {
  const range = ['HEAD^1', 'HEAD'];
  const out = execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', ...range, '--'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.split('\0').filter(Boolean);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const paths = process.env['GITHUB_EVENT_NAME'] === 'pull_request' ? changedPaths() : null;
  const lines = Object.entries(touched(paths)).map(([area, yes]) => `${area}=${String(yes)}\n`);
  process.stdout.write(`${paths ? `${String(paths.length)} files\n` : ''}${lines.join('')}`);
  const output = process.env['GITHUB_OUTPUT'];
  if (output) appendFileSync(output, lines.join(''));
}

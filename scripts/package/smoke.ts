/**
 * Judges a packed app: `pnpm package:smoke [--no-installers] [--report <file>]` (L29 §5.7). It looks
 * at the files first and then starts the app with `--smoke`, in a home folder of its own. With
 * `--installed <folder>` it judges the app that an installer put there, and `--confined` takes
 * nothing less than a command that ran in the sandbox (R5671).
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import type { Arch, Platform, Target } from './binaries.ts';
import { fuseProblems, readFuses } from '../../src/main/smoke/fuses.ts';
import { folderOf, packedApp } from './layout.ts';
import { binaryProblems, filesUnder, largest } from './prune.ts';
import { installers, megabytes, sizeProblems } from './size.ts';
import { confinedProblems, failedSteps, readReport } from './verdict.ts';

/** The app has 60 seconds. The rest is for its start and its end on a slow runner. */
const LIMIT_MS = 90_000;

const print = (line: string) => void process.stdout.write(line + '\n');

/** Everything that a program finds its own folders with, in one that is new and gone afterwards. */
function homeIn(folder: string): NodeJS.ProcessEnv {
  const temp = join(folder, 'tmp');
  mkdirSync(temp);
  const names = ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'KODA_DATA_DIR'];
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of names) env[name] = folder;
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) env[name] = temp;
  env['XDG_CONFIG_HOME'] = join(folder, '.config');
  env['XDG_CACHE_HOME'] = join(folder, '.cache');
  return env;
}

/**
 * What the app forgot in the home folder that it had. Libraries of the system may keep a cache of
 * fonts there. macOS makes a `Library` for each app. Windows keeps the files of a running program
 * locked, so the app cannot delete all of them.
 */
export function leftBehind(home: string, platform: string = process.platform): string[] {
  if (platform === 'win32') return [];
  const under = (name: string) => {
    const folder = join(home, name);
    return existsSync(folder) ? readdirSync(folder).map((entry) => `${name}/${entry}`) : [];
  };
  const own = platform === 'darwin' ? [] : readdirSync(home).filter((n) => !KNOWN.has(n));
  return [...own, ...under('tmp'), ...under('.cache').filter((n) => n !== '.cache/fontconfig')];
}
const KNOWN = new Set(['tmp', '.cache', 'report.json']);

function runApp(program: string, extra: readonly string[]) {
  const folder = mkdtempSync(join(tmpdir(), 'koda-run-'));
  const file = join(folder, 'report.json');
  try {
    const env = homeIn(folder);
    const args = ['--smoke', `--smoke-report=${file}`, ...extra];
    const done = spawnSync(program, args, { env, timeout: LIMIT_MS, encoding: 'utf8' });
    const said = `${done.stderr ?? ''}${done.stdout ?? ''}`.slice(-4_000);
    if (!existsSync(file))
      return {
        problems: [`The app wrote no report (code ${done.status}, ${done.signal})\n${said}`],
      };
    const report = readReport(readFileSync(file, 'utf8'));
    const problems = failedSteps(report);
    if (done.status !== 0) problems.push(`The app ended with code ${done.status}\n${said}`);
    const left = leftBehind(folder);
    if (left.length > 0) problems.push(`The app left ${left.join(', ')} behind`);
    return { problems, report };
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

async function main(args: string[]): Promise<number> {
  const root = resolve(import.meta.dirname, '../..');
  const target: Target = { platform: process.platform as Platform, arch: process.arch as Arch };
  const release = join(root, 'release');
  const valueOf = (name: string) => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const folder = valueOf('--installed') ?? join(release, folderOf(target.platform, target.arch));
  const app = packedApp(folder, target.platform);
  if (!existsSync(app.program)) throw new Error(`There is no packed app at ${app.program}`);

  const problems = binaryProblems(app, target);
  problems.push(...fuseProblems(await readFuses(app.program)));
  const made = installers(release);
  if (!args.includes('--no-installers')) problems.push(...sizeProblems(made));
  for (const { path, size } of made) print(`${path}: ${megabytes(size)}`);
  const big = largest(filesUnder(app.app), 10).map(
    ({ path, size }) => `${path} ${megabytes(size)}`,
  );
  print(`The largest files of the app:\n  ${big.join('\n  ')}`);

  // Chromium refuses its own sandbox for root, and a runner without the profile has none.
  const extra = args.includes('--no-sandbox') ? ['--no-sandbox'] : [];
  const run = runApp(app.program, extra);
  problems.push(...run.problems);
  for (const step of run.report?.steps ?? []) {
    const state = step.skipped ? 'not available' : step.ok ? 'ok' : 'FAILED';
    print(`${state.padEnd(14)}${step.name}: ${step.error ?? step.saw ?? ''} (${step.ms} ms)`);
  }
  for (const { part, reason } of run.report?.missingParts ?? [])
    print(`missing       ${part}: ${reason}`);
  if (args.includes('--confined')) problems.push(...confinedProblems(run.report));
  const file = valueOf('--report');
  if (file && run.report) writeFileSync(file, JSON.stringify(run.report, null, 2) + '\n');
  for (const problem of problems) console.error(`✗ ${problem}`);
  return problems.length > 0 ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = await main(process.argv.slice(2));

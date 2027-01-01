import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { arch, cpus, loadavg, release, totalmem } from 'node:os';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { BUDGETS, JOBS, RUN_JOBS, type Job } from './budgets.ts';
import { judge } from './gate.ts';
import { annotation, table } from './report.ts';
import { BaselineSchema, collect, RunSchema, type Run } from './result.ts';
import { addRun, alarms, HistorySchema } from './trend.ts';

/**
 * `pnpm perf [--job core] [--runner ci-linux] [--baseline] [--history file] [--no-build]`. Runs the
 * measurements one after the other, writes one JSON file and ends with 1 for a missing id or a
 * counter. A time never fails it (L27 §5.4). `pnpm perf:seed` only makes the workspaces.
 */

const root = resolve(import.meta.dirname, '..');
const { values, positionals } = parseArgs({
  allowPositionals: true,
  args: process.argv.slice(2).filter((arg) => arg !== '--'),
  options: {
    job: { type: 'string', multiple: true },
    runner: { type: 'string', default: process.env['KODA_PERF_RUNNER'] ?? 'local' },
    baseline: { type: 'boolean', default: false },
    history: { type: 'string' },
    build: { type: 'boolean', default: true },
    /** Rows that another job wrote with `KODA_PERF_OUT`, to judge without measuring. */
    from: { type: 'string' },
  },
  allowNegative: true,
});

const isJob = (name: string): name is Job => JOBS.some((job) => job === name);
const jobs = (values.job ?? RUN_JOBS).map((name) => {
  if (!isJob(name)) throw new Error(`no job ${name}: there are ${JOBS.join(', ')}`);
  return name;
});

/** The output of this command is its result, so it goes to the standard output. */
const print = (text: string) => process.stdout.write(`${text}\n`);
const bin = (name: string) => resolve(root, 'node_modules/.bin', name);
const CORE_BENCHES = [
  'perf/core',
  'src/core/api/compose/terminal-host.test.ts',
  'src/core/code/projects/workload.test.ts',
];

function run(name: string, args: string[], env: NodeJS.ProcessEnv = {}): boolean {
  const windows = process.platform === 'win32';
  const headless = process.platform === 'linux' && !process.env['DISPLAY'] && name === 'playwright';
  const command = headless ? 'xvfb-run' : bin(name);
  const all = headless ? ['-a', bin(name), ...args] : args;
  const { status } = spawnSync(command, all, {
    cwd: root,
    stdio: 'inherit',
    shell: windows,
    env: { ...process.env, ...env },
  });
  return status === 0;
}

const vitest = (...filters: string[]) => ['run', '--config', 'perf/vitest.config.ts', ...filters];
if (positionals[0] === 'seed')
  process.exit(run('vitest', vitest('perf/seed/make.perf.ts')) ? 0 : 1);

const at = new Date().toISOString();
const out = values.from ?? resolve(root, 'test-results/perf', at.replaceAll(/[:.]/g, '-'));
const load = process.platform === 'win32' ? null : (loadavg()[0] ?? null);
let ran = true;
if (!values.from) {
  mkdirSync(out, { recursive: true });
  const env = { KODA_PERF_OUT: out, KODA_PTY_BENCH: '1', KODA_PROJECT_BENCH: 'local' };
  if (values.build) ran = run('electron-vite', ['build', '--mode', 'test']);
  ran = run('vitest', vitest('perf/seed/make.perf.ts')) && ran;
  if (jobs.includes('core')) ran = run('vitest', vitest(...CORE_BENCHES), env) && ran;
  if (jobs.includes('soak')) ran = run('vitest', vitest('perf/soak'), env) && ran;
  const electron = jobs.filter((job) => job === 'electron' || job === 'soak');
  // The soak alone runs its own file only.
  const files = jobs.includes('electron') ? [] : ['soak'];
  if (electron.length > 0)
    ran =
      run('playwright', ['test', '--config', 'perf/playwright.config.ts', ...files], {
        ...env,
        KODA_PERF_JOBS: electron.join(','),
      }) && ran;
}

const file = resolve(out, 'rows.jsonl');
const lines = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
const result: Run = RunSchema.parse({
  runner: values.runner,
  machine: machine(),
  commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  at,
  load,
  ...collect(lines),
});
writeFileSync(resolve(out, 'run.json'), `${JSON.stringify(result, null, 2)}\n`);

const read = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));
const baselineFile = resolve(root, 'perf/baselines', `${values.runner}.json`);
if (values.baseline)
  writeFileSync(
    baselineFile,
    `${JSON.stringify({ runner: values.runner, counters: sorted(result.counters) }, null, 2)}\n`,
  );
// Only the measurements of the Core write counters with a baseline.
const baseline =
  jobs.includes('core') && existsSync(baselineFile)
    ? BaselineSchema.parse(read(baselineFile))
    : null;
const { failures, misses } = judge(result, baseline, jobs);

const summary = table(result);
writeFileSync(resolve(out, 'summary.md'), summary);
const page = process.env['GITHUB_STEP_SUMMARY'];
if (page) appendFileSync(page, summary);
print(`\n${summary}\nResult: ${resolve(out, 'run.json')}`);

if (values.history) {
  const known = existsSync(values.history)
    ? HistorySchema.parse(read(values.history))
    : { runner: values.runner, metrics: {} };
  const history = addRun(known, result);
  writeFileSync(values.history, `${JSON.stringify(history)}\n`);
  const upward = new Set(BUDGETS.filter((part) => part.atLeast).map((part) => part.id));
  const raised = alarms(history, upward);
  for (const alarm of raised) print(annotation(alarm));
  writeFileSync(resolve(out, 'alarms.json'), `${JSON.stringify(raised)}\n`);
}
for (const miss of misses) print(`Missed, reported only: ${miss}`);
for (const failure of failures) console.error(`Failed: ${failure}`);
if (!ran) console.error('Failed: a measurement ended with an error');
process.exitCode = ran && failures.length === 0 ? 0 : 1;

function machine(): string {
  const [first, ...rest] = cpus();
  const memory = `${String(Math.round(totalmem() / 2 ** 30))} GB`;
  return `${process.platform} ${release()} ${arch()}, ${String(rest.length + 1)} x ${first?.model.trim() ?? 'unknown processor'}, ${memory}`;
}

function sorted(counters: Run['counters']): Run['counters'] {
  return Object.fromEntries(Object.entries(counters).toSorted(([a], [b]) => (a < b ? -1 : 1)));
}

import { spawnSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';
import { z } from 'zod';

const root = resolve(import.meta.dirname, '../..');
const workflowFile = (name: string) =>
  readFileSync(resolve(root, '.github/workflows', name), 'utf8');

const Triggers = z.object({
  on: z.strictObject({
    push: z.strictObject({ branches: z.tuple([z.literal('main')]) }),
    pull_request: z.null(),
    workflow_dispatch: z.null(),
  }),
});
const Step = z.object({
  uses: z.string().optional(),
  run: z.string().optional(),
  with: z.record(z.string(), z.unknown()).default({}),
  env: z.record(z.string(), z.unknown()).default({}),
});
const Workflow = z.object({
  on: z.record(z.string(), z.unknown()),
  permissions: z.record(z.string(), z.string()).optional(),
  jobs: z.record(
    z.string(),
    z.object({
      needs: z.union([z.string().transform((one) => [one]), z.array(z.string())]).default([]),
      if: z.string().optional(),
      'timeout-minutes': z.number().optional(),
      permissions: z.record(z.string(), z.string()).optional(),
      strategy: z.object({ matrix: z.record(z.string(), z.array(z.unknown())) }).optional(),
      steps: z.array(Step),
    }),
  ),
});

function parseWorkflow(source: string): unknown {
  const doc = parseDocument(source, {
    version: '1.2',
    schema: 'core',
    stringKeys: true,
    uniqueKeys: true,
    resolveKnownTags: false,
    prettyErrors: false,
  });
  if (doc.errors.length || doc.warnings.length) throw new Error('Invalid CI workflow YAML');
  return doc.toJS();
}
const read = (name: string) => Workflow.parse(parseWorkflow(workflowFile(name)));
const hasCiTriggers = (source: string) => Triggers.safeParse(parseWorkflow(source)).success;

const NAMES = globSync('*.yml', { cwd: resolve(root, '.github/workflows') }).sort();
const ACTIONS = globSync('.github/actions/*/action.yml', { cwd: root }).sort();
const ci = read('ci.yml');

it.each([...NAMES.map((name) => `.github/workflows/${name}`), ...ACTIONS])(
  'L29 AC 11: %s takes every action of others by its commit and says which version that is',
  (path) => {
    const lines = readFileSync(resolve(root, path), 'utf8').split('\n');
    const uses = lines.filter((line) => /^\s*(?:- )?uses: (?!\.\/|\*)/.test(line));
    for (const line of uses)
      expect(line).toMatch(/uses: (?:&[\w-]+ )?[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  },
);

describe.each(NAMES)('%s', (name) => {
  const { on, permissions, jobs } = read(name);
  it('L29 §5.7: has no right by itself. Each job names its own, and ends in the end', () => {
    expect(permissions).toEqual({});
    for (const [job, { permissions: own, 'timeout-minutes': limit }] of Object.entries(jobs)) {
      expect(own, job).toBeDefined();
      expect(limit, job).toBeLessThanOrEqual(120);
    }
  });
  it('L29 §5.7: leaves no token in the files of a checkout', () => {
    for (const { steps } of Object.values(jobs))
      for (const { uses = '', with: given } of steps)
        if (uses.startsWith('actions/checkout@'))
          expect(given).toMatchObject({ 'persist-credentials': false });
  });
  it('L29 §5.7: gives no secret and no target to a pull request', () => {
    expect(Object.keys(on)).not.toContain('pull_request_target');
    if ('pull_request' in on) expect(workflowFile(name)).not.toMatch(/secrets[.[]|head_ref/);
  });
});

it('L29 §5.7: a pull request can write nothing but what CodeQL found', () => {
  const writers = NAMES.filter((name) => 'pull_request' in read(name).on).flatMap((name) =>
    Object.entries(read(name).jobs).flatMap(([job, { permissions = {}, if: when }]) =>
      Object.entries(permissions).flatMap(([right, kind]) =>
        kind === 'write' ? [{ name, job, right, when }] : [],
      ),
    ),
  );
  expect(writers).toEqual([
    {
      ...{ name: 'ci.yml', job: 'perf-trend', right: 'issues' },
      when: "always() && github.ref == 'refs/heads/main'",
    },
    { name: 'codeql.yml', job: 'codeql', right: 'security-events', when: undefined },
  ]);
});

describe('the gate `ci`', () => {
  const gate = ci.jobs['ci'];
  it('L28 §5.9: waits for every job but the one that reports', () => {
    const others = Object.keys(ci.jobs).filter((job) => !['ci', 'perf-trend'].includes(job));
    expect([...(gate?.needs ?? [])].sort()).toEqual(others.sort());
    expect(gate?.if).toBe('always()');
  });

  it('L28 §5.9: leaves a job out only by what the change touches, and never the static checks', () => {
    const { outputs } = z
      .object({
        jobs: z.object({ changes: z.object({ outputs: z.record(z.string(), z.string()) }) }),
      })
      .parse(parseWorkflow(workflowFile('ci.yml'))).jobs.changes;
    for (const [job, { if: when, needs }] of Object.entries(ci.jobs)) {
      if (['changes', 'ci', 'perf-trend'].includes(job)) continue;
      expect(needs.length, job).toBeGreaterThan(0);
      if (when === undefined) continue;
      const area = /^needs\.changes\.outputs\.(\w+) == 'true'$/.exec(when)?.[1] ?? '';
      expect(Object.keys(outputs), job).toContain(area);
    }
    expect(ci.jobs['static']).toMatchObject({ needs: ['changes'] });
    expect(ci.jobs['static']?.if).toBeUndefined();
  });

  const line = gate?.steps[0]?.run ?? 'false';
  const hasJq = spawnSync('jq', ['--version']).status === 0;
  it.skipIf(process.platform === 'win32' || !hasJq).each([
    [['success', 'success'], 0],
    [['success', 'skipped'], 0],
    [['success', 'failure'], 1],
    [['cancelled', 'success'], 1],
  ])('L28 §5.9: jobs that end with %j end it with %i', (results, status) => {
    const jobs = Object.fromEntries(results.map((result, n) => [`job-${String(n)}`, { result }]));
    const env = { PATH: process.env['PATH'], JOBS: JSON.stringify(jobs) };
    expect(spawnSync('bash', ['-e', '-o', 'pipefail', '-c', line], { env }).status).toBe(status);
  });
});

it('N17: Linux and macOS require the active sandbox, and every system a browser', () => {
  const linux = ci.jobs['unit'];
  const systems = ci.jobs['unit-systems'];
  const shards = linux?.strategy?.matrix['shard'] ?? [];
  expect(systems?.strategy?.matrix).toEqual({
    os: ['macos-latest', 'windows-latest'],
    shard: shards,
  });
  expect(linux?.steps.some(({ uses }) => uses === './.github/actions/sandbox')).toBe(true);
  for (const [job, start] of [
    [linux, 'pnpm test --shard'],
    [systems, 'pnpm exec vitest run --project node --project relay --shard'],
  ] as const) {
    const last = job?.steps.at(-1);
    expect(last?.run).toBe(`${start} \${{ matrix.shard }}/${String(shards.length)}`);
    expect(last?.env).toEqual({ KODA_REQUIRE_CHROMIUM: '1' });
  }
  if (process.env.CI && ['darwin', 'linux'].includes(process.platform)) {
    expect(process.env['KODA_REQUIRE_SANDBOX']).toBe('1');
  }
});

it.each([
  { file: 'ci.yml', job: 'perf', start: /^pnpm perf --runner ci-linux --history / },
  { file: 'soak.yml', job: 'soak', start: /^pnpm perf --job soak --runner ci-linux --history / },
])(
  'L27 §5.4: the job $job that measures cannot write, and the one that writes runs one program',
  ({ file, job, start }) => {
    const { jobs } = read(file);
    const lines = (name: string) => jobs[name]?.steps.flatMap(({ run }) => run ?? []) ?? [];
    expect(jobs[job]?.permissions).toEqual({ contents: 'read' });
    expect(lines(job)).toEqual([expect.stringMatching(start)]);
    const trend = jobs[`${job}-trend`];
    expect(trend).toMatchObject({
      if: "always() && github.ref == 'refs/heads/main'",
      permissions: { contents: 'read', issues: 'write' },
    });
    expect(trend?.steps).toContainEqual(
      expect.objectContaining({ uses: './.github/actions/setup', with: { scripts: false } }),
    );
    expect(lines(`${job}-trend`)).toEqual([
      'node --experimental-strip-types --no-warnings perf/issues.ts',
    ]);
  },
);

it('L28 AC 13 / L29 AC 1: CI runs for main, pull requests and dispatch', () => {
  expect(hasCiTriggers(workflowFile('ci.yml'))).toBe(true);
});

const push = 'push: {branches: [main]}';
const events = 'pull_request: null, workflow_dispatch: null';
it.each([
  ['comment', `on: {push: {branches: [next]}, ${events}} # main`],
  ['wrong event', `on: {${push}, pull_request_target: null, workflow_dispatch: null}`],
  ['job name', `on: {${push}, pull_request: null}\njobs: {workflow_dispatch: {}}`],
  ['excluded branch', `on: {push: {branches: [main, '!main']}, ${events}}`],
  ['path filter', `on: {push: {branches: [main], paths: ['docs/**']}, ${events}}`],
  [
    'filter of pull requests',
    `on: {${push}, pull_request: {branches: [main]}, workflow_dispatch: null}`,
  ],
])('rejects a misleading CI trigger in a %s', (_reason, source) => {
  expect(hasCiTriggers(source)).toBe(false);
});

it('rejects duplicate event keys before checking the triggers', () => {
  expect(() => hasCiTriggers('on: {push: null, push: null}')).toThrow('Invalid CI workflow YAML');
});

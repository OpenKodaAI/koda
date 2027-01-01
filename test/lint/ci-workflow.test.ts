import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { parseDocument } from 'yaml';
import { z } from 'zod';

const workflowShape = z.object({
  on: z.object({
    push: z.strictObject({ branches: z.array(z.string()) }),
    pull_request: z.strictObject({}).nullable(),
    workflow_dispatch: z.object({}).nullable(),
  }),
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
  return doc.toJS({ maxAliasCount: 0 });
}

function hasCiTriggers(source: string): boolean {
  const workflow = workflowShape.safeParse(parseWorkflow(source));
  if (!workflow.success) return false;
  const { branches } = workflow.data.on.push;
  return (
    branches.includes('main') &&
    branches.includes('claude/**') &&
    branches.every((branch) => !branch.startsWith('!'))
  );
}

const workflowFile = (name: string) =>
  readFileSync(resolve(import.meta.dirname, '../..', '.github', 'workflows', name), 'utf8');
const source = workflowFile('ci.yml');

it('N17: Linux and macOS require the active sandbox at the check step', () => {
  const {
    jobs: { check },
  } = z
    .object({
      jobs: z.object({
        check: z.object({
          strategy: z.object({ matrix: z.object({ os: z.array(z.string()) }) }),
          steps: z.array(
            z.object({
              run: z.string().optional(),
              name: z.string().optional(),
              env: z.record(z.string(), z.unknown()).optional(),
            }),
          ),
        }),
      }),
    })
    .parse(parseWorkflow(source));
  expect(check.strategy.matrix.os).toEqual(
    expect.arrayContaining(['ubuntu-latest', 'macos-latest', 'windows-latest']),
  );
  const unit = check.steps.find((step) => step.run === 'pnpm check');
  if (process.env.CI && ['darwin', 'linux'].includes(process.platform)) {
    expect(process.env['KODA_REQUIRE_SANDBOX']).toBe('1');
  }
  expect(unit?.env?.['KODA_SANDBOX_REPORT']).toBeTruthy();
  expect(check.steps.some((step) => step.name === 'Real sandbox suite ran or skipped')).toBe(true);
});

it.each([
  { file: 'ci.yml', job: 'perf', start: /^pnpm perf --runner ci-linux --history / },
  { file: 'soak.yml', job: 'soak', start: /^pnpm perf --job soak --runner ci-linux --history / },
])(
  'L27 §5.4: the job $job that measures cannot write, and the one that writes runs one program',
  ({ file, job, start }) => {
    const { jobs } = z
      .object({
        jobs: z.record(
          z.string(),
          z.object({
            permissions: z.record(z.string(), z.string()).optional(),
            if: z.string().optional(),
            steps: z.array(z.object({ run: z.string().optional() })),
          }),
        ),
      })
      .parse(parseWorkflow(workflowFile(file)));
    const lines = (name: string) => jobs[name]?.steps.flatMap(({ run }) => run ?? []) ?? [];
    expect(jobs[job]?.permissions).toEqual({ contents: 'read' });
    expect(lines(job).at(-1)).toMatch(start);
    expect(jobs[`${job}-trend`]).toMatchObject({
      if: "always() && github.ref == 'refs/heads/main'",
      permissions: { contents: 'read', issues: 'write' },
    });
    expect(lines(`${job}-trend`).slice(1)).toEqual([
      'pnpm install --frozen-lockfile --ignore-scripts',
      'node --experimental-strip-types --no-warnings perf/issues.ts',
    ]);
  },
);

it('L28 AC 13 / L29 AC 1: CI runs for main, claude/**, pull requests and dispatch', () => {
  expect(hasCiTriggers(source)).toBe(true);
});

it.each(['ci.yml', 'soak.yml'])(
  'L29 §5.7: %s checks a pull request as it would be merged, also one from a fork',
  (file) => {
    const { jobs } = z
      .object({
        jobs: z.record(
          z.string(),
          z.object({ steps: z.array(z.object({ run: z.string().optional() })) }),
        ),
      })
      .parse(parseWorkflow(workflowFile(file)));
    const [first, ...more] = Object.values(jobs).map(({ steps }) => steps[0]?.run ?? '');
    expect(more.every((run) => run === first)).toBe(true);
    // The branch of a fork is not in this repository, or it is another one with the same name.
    expect(workflowFile(file)).not.toContain('head_ref');
    expect(first).toMatch(
      /= pull_request \];? then\n(?: .*\n)* +git fetch .*"\$GITHUB_REF"\n +git checkout -q FETCH_HEAD\nelse\n +git clone .*--branch "\$GITHUB_REF_NAME"/,
    );
  },
);

const push = "push: {branches: [main, 'claude/**']}";
const events = 'pull_request: null, workflow_dispatch: null';
it.each([
  ['comment', `on: {push: {branches: [main]}, ${events}} # claude/**`],
  ['wrong event', `on: {${push}, pull_request_target: null, workflow_dispatch: null}`],
  ['job name', `on: {${push}, pull_request: null}\njobs: {workflow_dispatch: {}}`],
  ['excluded branch', `on: {push: {branches: [main, 'claude/**', '!main']}, ${events}}`],
  ['path filter', `on: {push: {branches: [main, 'claude/**'], paths: ['docs/**']}, ${events}}`],
])('rejects a misleading CI trigger in a %s', (_reason, source) => {
  expect(hasCiTriggers(source)).toBe(false);
});

it('rejects duplicate event keys and alias expansion before checking the triggers', () => {
  expect(() => hasCiTriggers('on: {push: null, push: null}')).toThrow('Invalid CI workflow YAML');
  expect(() => hasCiTriggers('defaults: &events [push]\non: *events')).toThrow(/alias/i);
});

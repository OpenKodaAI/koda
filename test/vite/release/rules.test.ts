import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readWorkflow, type Workflow } from '../../fixtures/release/workflow';

/** What an attacker of the release would look for (L29 §5.7, §6). `ci.yml` has its own owner. */
const root = resolve(import.meta.dirname, '../../..');
const NAMES = ['release.yml', 'rollout.yml', 'pages.yml', 'integrations.yml'] as const;
const source = (name: string) => readFileSync(join(root, '.github/workflows', name), 'utf8');
const jobsOf = (workflow: Workflow) => Object.entries(workflow.jobs);
const environmentOf = (job: Workflow['jobs'][string]) =>
  typeof job.environment === 'object' ? job.environment.name : job.environment;

describe.each(NAMES)('%s', (name) => {
  const text = source(name);
  const workflow = readWorkflow(name);
  const steps = jobsOf(workflow).flatMap(([job, { steps: all }]) =>
    all.map((step) => ({ job, ...step })),
  );

  it('L29 AC 11: takes every action by its commit and says which version that is', () => {
    const uses = text.split('\n').filter((line) => /^\s*(?:- )?uses: (?!\*)/.test(line));
    expect(uses.length).toBeGreaterThan(0);
    for (const line of uses)
      expect(line).toMatch(/uses: (?:&[\w-]+ )?[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  });

  it('L29 AC 11: has no right by itself, and each job names its own', () => {
    expect(workflow.permissions).toEqual({});
    for (const [job, { permissions }] of jobsOf(workflow)) {
      expect(permissions, job).toBeDefined();
      expect(permissions?.['contents'], job).toMatch(/^(?:read|write)$/);
    }
  });

  it('L29 AC 11: no pull request starts it, and nobody stops it half way', () => {
    const started = Object.keys(workflow.on);
    expect(
      started.filter((event) => /pull_request|workflow_run|issue|repository_dispatch/.test(event)),
    ).toEqual([]);
    expect(workflow.concurrency['cancel-in-progress']).toBe(false);
    // A branch of a fork has no way in, and a file of another run has none either.
    expect(text).not.toMatch(/actions\/cache@|^\s+cache: /m);
    for (const { with: given, uses } of steps)
      if (uses?.startsWith('actions/setup-node@'))
        expect(given['package-manager-cache']).toBe('false');
  });

  it('L29 AC 11: a secret is in the environment of one step of a job with `release`', () => {
    for (const [job, { steps: all, environment, env, ...rest }] of jobsOf(workflow)) {
      const secret = /secrets\./;
      expect(JSON.stringify({ env, rest: { ...rest, outputs: rest.outputs } }), job).not.toMatch(
        secret,
      );
      for (const { env: own, ...step } of all) {
        // Neither a line of a shell nor an input of an action has one.
        expect(JSON.stringify(step), job).not.toMatch(secret);
        if (secret.test(JSON.stringify(own)))
          expect(environmentOf({ ...rest, steps: all, env, environment }), job).toBe('release');
      }
    }
    expect(JSON.stringify(workflow.env)).not.toMatch(/secrets\./);
    expect(text).not.toMatch(/toJSON\(|secrets\[|secrets: inherit/);
  });

  it('L29 AC 11: no expression that a person can fill in is a part of a script', () => {
    for (const { run = '', job } of steps)
      for (const [, words = ''] of run.matchAll(/\$\{\{\s*(.+?)\s*\}\}/g))
        expect(words, job).toMatch(/^(?:matrix\.\w+|steps\.\w+\.outcome)$/);
    // The token is in no argument: every process of the runner can read those.
    for (const { run = '' } of steps) expect(run).not.toMatch(/https:\/\/[^\s"]*TOKEN/);
  });

  it('L29 §5.7: calls only scripts that are there', () => {
    const found = steps.flatMap(({ run = '' }) => [
      ...run.matchAll(/(?<![\w/])scripts\/[\w./-]+/g),
    ]);
    expect(found.length).toBeGreaterThan(0);
    for (const [path] of found) expect(existsSync(join(root, path)), path).toBe(true);
  });
});

describe('the jobs that hold a key', () => {
  const release = readWorkflow('release.yml');
  it('L29 AC 11: the release key is where nothing is built and no script of a package runs', () => {
    for (const workflow of [release, readWorkflow('rollout.yml')])
      for (const [job, { steps }] of jobsOf(workflow)) {
        if (!steps.some(({ env }) => 'RELEASE_SIGNING_KEY' in env)) continue;
        const lines = steps.map(({ run = '' }) => run).join('\n');
        expect(lines, job).toContain('pnpm install --frozen-lockfile --ignore-scripts');
        expect(lines, job).not.toMatch(/pnpm (?!install)|pnpm install --frozen-lockfile$/m);
      }
  });
  it('L29 AC 11: only the last job can write to the repository, and it builds nothing', () => {
    const writers = jobsOf(release).filter(([, { permissions }]) =>
      Object.values(permissions ?? {}).includes('write'),
    );
    expect(writers.map(([job]) => job)).toEqual(['release']);
    expect(
      jobsOf(readWorkflow('rollout.yml')).map(([job, { permissions }]) => [job, permissions]),
    ).toEqual([
      ['feeds', { contents: 'write' }],
      ['relay-image', { contents: 'read', packages: 'write' }],
      ['cask', { contents: 'read' }],
    ]);
  });
  it('L27 AC 14: measures the speed on both systems for the checklist, and no job waits for it', () => {
    const perf = release.jobs['perf'];
    expect(perf?.strategy?.matrix.include).toEqual([
      { os: 'macos-15', runner: 'hosted-mac' },
      { os: 'windows-2025', runner: 'hosted-win' },
    ]);
    expect(perf?.permissions).toEqual({ contents: 'read' });
    const lines = perf?.steps.map(({ run = '' }) => run);
    expect(lines).toContain('pnpm perf --runner ${{ matrix.runner }}');
    expect(perf?.steps.at(-1)).toMatchObject({
      if: 'always()',
      with: { name: 'perf-${{ matrix.runner }}', path: 'test-results/perf' },
    });
    expect(jobsOf(release).filter(([, { needs }]) => needs.includes('perf'))).toEqual([]);
  });
  it('L29 AC 11: a tag starts a release, and a person the rest', () => {
    expect(release.on).toEqual({ push: { tags: ['v*.*.*'] } });
    expect(Object.keys(readWorkflow('rollout.yml').on)).toEqual([
      ...['workflow_dispatch', 'release', 'schedule'],
    ]);
    expect(readWorkflow('pages.yml').on).toEqual({
      push: { branches: ['main'], paths: ['site/**'] },
    });
  });
});

it('L29 §5.7: the program of the steps starts as the workflows start it, and names its steps', () => {
  const start = () =>
    execFileSync(
      process.execPath,
      [
        '--experimental-strip-types',
        '--no-warnings',
        join(root, 'scripts/release/index.ts'),
        'nothing',
      ],
      { encoding: 'utf8', stdio: 'pipe', env: { PATH: process.env['PATH'] } },
    );
  expect(start).toThrow(/Say one of begin, tracks, keychain/);
}, 30_000);

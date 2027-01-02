import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { AREAS, touched, type Area } from '../../scripts/ci/changes';
import { tempDir } from '../../src/core/kernel/testing';

const areas = (...paths: string[]) => AREAS.filter((area) => touched(paths)[area]);

it.each<[string, readonly Area[]]>([
  ['README.md', []],
  ['docs/architecture.md', []],
  ['docs/adr/0206-one-gate.md', []],
  // Unit tests read these.
  ['docs/spec/logic/L28-testing-quality.md', ['unit']],
  ['docs/testing/spec-coverage.json', ['unit']],
  ['docs/research/integrations/guides/slack.md', ['unit']],
  ['.github/workflows/release.yml', ['unit']],
  ['src/renderer/src/features/chat/index.ts', ['unit', 'app']],
  ['e2e/chat.spec.ts', ['unit', 'app']],
  ['src/core/agents/index.ts', ['unit', 'app', 'core']],
  ['src/contracts/rpc/index.ts', ['unit', 'app', 'core']],
  ['helpers/hook/main.c', ['unit', 'app', 'core', 'package']],
  ['electron-builder.config.ts', ['unit', 'app', 'core', 'package']],
  ['packages/relay/package.json', ['unit', 'app', 'core', 'dependencies']],
  ['scripts/audit-exceptions.json', ['unit', 'app', 'core', 'dependencies']],
  ['pnpm-lock.yaml', AREAS],
  ['.github/workflows/ci.yml', AREAS],
  ['.github/actions/setup/action.yml', AREAS],
  ['scripts/ci/changes.ts', AREAS],
])('L29 §5.7: a change of %s starts %j', (path, expected) => {
  expect(areas(path)).toEqual(expected);
});

it('L29 §5.7: one file is enough, and a path that no rule knows starts the jobs of the Core', () => {
  expect(areas('README.md', 'src/renderer/index.html', 'docs/spec/01.md')).toEqual(['unit', 'app']);
  expect(areas('a-new-folder/file.ts')).toEqual(['unit', 'app', 'core']);
});

it('L29 §5.7: a run that is not of a pull request leaves nothing out', () => {
  expect(Object.values(touched(null))).toEqual(AREAS.map(() => true));
});

it('L29 §5.7: reads what the merge commit of a pull request changes, and not what its base did', () => {
  const { path: root, cleanup } = tempDir();
  onTestFinished(cleanup);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  const commit = (path: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), path);
    git('add', '.');
    git('-c', 'user.name=Koda', '-c', 'user.email=koda@example.com', 'commit', '-qm', path);
  };
  git('init', '-q', '-b', 'main');
  commit('README.md');
  git('checkout', '-q', '-b', 'change');
  commit('docs/spec/ação.md');
  git('checkout', '-q', 'main');
  commit('src/core/index.ts');
  const who = ['-c', 'user.name=Koda', '-c', 'user.email=koda@example.com'];
  git(...who, 'merge', '-q', '--no-ff', '-m', 'merge', 'change');

  const script = resolve(import.meta.dirname, '../../scripts/ci/changes.ts');
  const output = join(root, 'output.txt');
  const run = (event: string) => {
    writeFileSync(output, '');
    execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', script], {
      cwd: root,
      env: { PATH: process.env['PATH'], GITHUB_EVENT_NAME: event, GITHUB_OUTPUT: output },
      stdio: 'pipe',
    });
    return readFileSync(output, 'utf8').trim().split('\n');
  };
  expect(run('pull_request')).toEqual(AREAS.map((area) => `${area}=${String(area === 'unit')}`));
  expect(run('push')).toEqual(AREAS.map((area) => `${area}=true`));
});

import { describe, expect, it } from 'vitest';
import { evaluate } from '../decide/steps';
import { callFacts, policyContext, WORKTREE } from '../testing';
import type { ShellTarget } from './types';

const flags = { send: true, spend: true, delete: true, publish: false };
const decide = (line: string, target: ShellTarget = 'posix') => {
  const command = { line, target, cwd: WORKTREE };
  const call = callFacts({ toolName: 'shell', classes: ['execute'], command });
  const context = policyContext({ mode: 'full-access', flags });
  const out = evaluate(call, context, { agentId: null, dynamicClasses: false });
  return `${out.decision}:${out.reasons.join(',')}`;
};

const PUBLISH = [
  'npm publish',
  'pnpm publish',
  'env npm publish',
  'npx -y npm publish',
  'twine upload x',
  'corepack pnpm publish',
  'corepack npm publish',
  'corepack npm@10 publish --tag next',
  'python3 -m twine upload dist/x',
  'python3 -mtwine upload dist/x',
  'python3 -m twine.__main__ upload dist/x',
  'python3 -mtwine.__main__ upload dist/x',
  'npm publ',
  'npm pu',
  'npm --registry http://127.0.0.1:4873 publish',
  'npm -w pkg publish',
  'node node_modules/npm/bin/npm-cli.js publish',
  'strace cargo publish',
  'uv publish',
  'poetry publish --build',
  'python3 -m poetry publish',
  'gem push x.gem',
  'gem pus x.gem',
  'dotnet nuget push x.nupkg',
];

describe('an agent that may not publish (L09 §5.2 step 6, §5.7.4)', () => {
  it('L09 §5.7.4: a publisher counts in every argument tail and under each short word', () => {
    for (const line of [
      ...PUBLISH,
      "sh -c 'corepack npm publ'",
      'cd pkg && npm publish',
      'nice python3.12 -m twine upload dist/x',
    ])
      expect(decide(line), line).toBe('deny:flag_publish');
  });

  it('L09 §5.7.4: the same lines on Windows', () => {
    for (const line of [
      ...PUBLISH,
      'NPM.CMD publish',
      'corepack.cmd pnpm publish',
      'py -m twine upload dist\\x',
      'Publish-Module -Name x',
      'Publish-PSResource -Path x',
    ])
      expect(decide(line, 'win32'), line).toBe('deny:flag_publish');
  });

  it('L09 §5.7.4: daily lines of the same programs are no publish', () => {
    for (const target of ['posix', 'win32'] as const)
      for (const line of [
        'npm test',
        'npm test -- publish',
        'corepack enable',
        'git commit -m "npm publish notes"',
        'git log publish',
        'python3 -m pytest upload',
        'twine check dist/x',
        'gem list',
      ])
        expect(decide(line, target), `${target} ${line}`).not.toContain('publish');
    for (const line of ['grep npm publish.md', 'echo npm publish', 'rg npm publish'])
      expect(decide(line), line).not.toContain('flag_publish');
  });
});

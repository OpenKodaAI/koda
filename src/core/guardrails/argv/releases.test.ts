import { describe, expect, it } from 'vitest';
import { evaluate } from '../decide/steps';
import type { GitRefs } from '../paths/git-refs';
import { callFacts, policyContext, WORKTREE } from '../testing';
import type { ShellTarget } from './types';

const repo = (branch: string | null): GitRefs => ({
  branch,
  main: ['develop'],
  isTag: (name) => name === 'spring-release',
});

function decide(
  line: string,
  { may = false, refs = repo('koda/fix'), target = 'posix' as ShellTarget } = {},
  folders: string[] = [],
) {
  const command = { line, target, cwd: WORKTREE };
  const call = callFacts({ toolName: 'shell', classes: ['execute'], command });
  const context = policyContext({
    mode: 'full-access',
    flags: { send: true, spend: true, delete: true, publish: may },
    gitRefs: (folder) => {
      folders.push(folder);
      return refs;
    },
  });
  const out = evaluate(call, context, { agentId: null, dynamicClasses: false });
  return `${out.decision}:${out.reasons.join(',')}`;
}

const RELEASES = [
  'git push origin main',
  'git push -u origin HEAD:main',
  'git push origin refs/heads/master',
  'git push origin develop',
  'git push origin v1.0.0',
  'git push origin spring-release',
  'git push origin tag spring',
  'git push origin refs/tags/spring',
  'git push --tags',
  'git push --follow-tags origin koda/fix',
  'git -C pkg push origin main',
  'strace git push origin main',
  'gh release create v1.0.0 dist/app.zip',
  'gh -R acme/app release upload v1.0.0 app.zip',
  'gh pr merge 5 --merge',
  'gh repo edit --visibility public',
  'gh repo create acme/app --public',
  'glab mr merge 5',
  'docker push acme/app',
  'docker buildx build --push -t acme/app .',
  'vercel deploy --prod',
  'vercel --prod',
  'vercel',
  'npx vercel@latest deploy',
  'pnpm exec wrangler pages deploy dist',
  'fly deploy',
  'gcloud run deploy app --source .',
];

describe('an agent that may not publish and a release (L09 §5.5, §5.7.4)', () => {
  it('L09 §5.5: a release, a deploy, the main branch and a tag need the flag', () => {
    for (const target of ['posix', 'win32'] as const)
      for (const line of RELEASES)
        expect(decide(line, { target }), `${target} ${line}`).toBe('deny:flag_publish');
    expect(decide("sh -c 'git push origin main'")).toBe('deny:flag_publish');
  });

  it('L09 §5.7.4: an agent that may publish does them without a card in full access', () => {
    for (const line of RELEASES)
      // `npx` may run anything, so a line with it asks in any case.
      expect(decide(line, { may: true }), line).toMatch(/^(allow|ask):mode_full-access$/);
  });

  it('L09 §5.7.4: a push without a branch sends the one that is checked out', () => {
    for (const line of ['git push', 'git push origin', 'git push -u origin HEAD']) {
      expect(decide(line), line).toBe('allow:mode_full-access');
      expect(decide(line, { refs: repo('develop') }), line).toBe('deny:flag_publish');
      expect(decide(line, { refs: repo('main') }), line).toBe('deny:flag_publish');
      expect(decide(line, { refs: repo(null) }), line).toBe('ask:dangerous_command');
    }
    const asked: string[] = [];
    decide('git -C ../other -C pkg push', {}, asked);
    expect(asked).toEqual([`${WORKTREE.slice(0, WORKTREE.lastIndexOf('/'))}/other/pkg`]);
  });

  it('L09 §5.7.4: daily lines of the same programs are no release', () => {
    for (const line of [
      'git push origin koda/fix',
      'git push -u origin feature/main-menu',
      'git push -o ci.skip origin koda/fix',
      'git push --dry-run origin main',
      'git pull origin main',
      'git log main',
      'git commit -m "gh release create"',
      'gh pr create --title main',
      'gh release list',
      'gh release create --help',
      'gh repo edit --visibility private',
      'gh gist create notes.md',
      'docker build -t push .',
      'docker pull acme/app',
      'vercel dev',
      'vercel --version',
      'wrangler dev',
      'grep docker push.md',
      'echo gh pr merge',
    ])
      expect(decide(line), line).toBe('allow:mode_full-access');
  });
});

import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tempDir } from '../../kernel/testing';
import { gitRefs } from './git-refs';

describe('what a repository on the disk says about its branches (L09 §5.7.4)', () => {
  let dir: ReturnType<typeof tempDir>;
  let root = '';
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], {
      cwd,
      stdio: 'ignore',
    });

  beforeAll(() => {
    dir = tempDir('koda-git-refs-');
    root = realpathSync(dir.path);
    const first = join(root, 'first');
    mkdirSync(first);
    git(first, 'init', '-b', 'develop');
    git(first, 'commit', '--allow-empty', '-m', 'one');
    git(first, 'tag', 'spring');
    git(root, 'clone', first, 'copy');
    const copy = join(root, 'copy');
    git(copy, 'checkout', '-b', 'fix/a');
    git(copy, 'pack-refs', '--all');
    git(copy, 'tag', 'summer');
    git(copy, 'worktree', 'add', '-b', 'fix/b', join(root, 'tree'));
    mkdirSync(join(copy, 'src/deep'), { recursive: true });
  });
  afterAll(() => dir.cleanup());

  it('L09 §5.7.4: reads the branch, the main branch of the remote and the tags', () => {
    for (const [folder, branch] of [
      ['copy', 'fix/a'],
      ['copy/src/deep', 'fix/a'],
      ['tree', 'fix/b'],
    ] as const) {
      const refs = gitRefs(join(root, folder));
      expect(refs?.branch, folder).toBe(branch);
      expect(refs?.main, folder).toEqual(['develop']);
      expect(['spring', 'summer', 'autumn'].map((name) => refs?.isTag(name))).toEqual([
        true,
        true,
        false,
      ]);
    }
  });

  it('L09 §5.7.4: says nothing where it cannot tell', () => {
    expect(gitRefs(root)).toBeNull();
    const copy = join(root, 'copy');
    git(copy, 'checkout', '--detach');
    expect(gitRefs(copy)?.branch).toBeNull();
    writeFileSync(join(copy, '.git/HEAD'), 'ref: refs/heads/.invalid\n');
    expect(gitRefs(copy)?.branch).toBeNull();
  });
});

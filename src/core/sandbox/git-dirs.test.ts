import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tempDir } from '../kernel/testing';
import { gitDirsOf, gitdirLine } from './git-dirs';

let dir: ReturnType<typeof tempDir>;
let root = '';
beforeEach(() => {
  dir = tempDir('koda-gitdirs-');
  root = realpathSync(dir.path);
});
afterEach(() => dir.cleanup());

describe('gitdirs of the write roots (L09 §5.9, §5.10, AC 35)', () => {
  it('a plain checkout protects <root>/.git', () => {
    const wt = join(root, 'repo');
    mkdirSync(join(wt, '.git', 'hooks'), { recursive: true });
    expect(gitDirsOf([wt])).toEqual([join(wt, '.git')]);
  });

  it('a linked worktree protects its own gitdir and the common dir that holds config and hooks', () => {
    const main = join(root, 'main');
    const linked = join(main, '.git', 'worktrees', 'feature');
    mkdirSync(join(main, '.git', 'hooks'), { recursive: true });
    mkdirSync(linked, { recursive: true });
    writeFileSync(join(linked, 'commondir'), '../..\n');
    const wt = join(root, 'feature');
    mkdirSync(wt);
    writeFileSync(join(wt, '.git'), `gitdir: ${linked}\n`);
    expect(gitDirsOf([wt]).sort()).toEqual([join(main, '.git'), linked].sort());
  });

  it('a relative gitdir line resolves against the root; roots without a repository add nothing', () => {
    const sub = join(root, 'super', 'sub');
    const modules = join(root, 'super', '.git', 'modules', 'sub');
    mkdirSync(sub, { recursive: true });
    mkdirSync(modules, { recursive: true });
    writeFileSync(join(sub, '.git'), 'gitdir: ../.git/modules/sub\n');
    const plain = join(root, 'plain');
    mkdirSync(plain);
    expect(gitDirsOf([sub, plain, join(root, 'missing')])).toEqual([modules]);
  });

  it('a dangling or malformed .git file adds nothing', () => {
    const wt = join(root, 'broken');
    mkdirSync(wt);
    writeFileSync(join(wt, '.git'), 'gitdir: /no/such/dir\n');
    const other = join(root, 'other');
    mkdirSync(other);
    writeFileSync(join(other, '.git'), 'not a gitdir line');
    expect(gitDirsOf([wt, other])).toEqual([]);
    expect(gitdirLine('gitdir:   /x/y  \n')).toBe('/x/y');
    expect(gitdirLine(null)).toBeNull();
  });
});

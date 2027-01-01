import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tempDir } from '../../kernel/testing';
import { evaluate } from '../decide/steps';
import { isInstructionFile, isWorkflowFile } from '../paths/patterns';
import { namesUnder } from '../paths/scan';
import { callFacts, policyContext, type ContextOverrides, WORKTREE } from '../testing';
import type { ShellTarget } from './types';

const opts = { agentId: null, dynamicClasses: false };
const decide = (line: string, target: ShellTarget = 'posix', extra: ContextOverrides = {}) => {
  const cwd = extra.scope?.cwd ?? WORKTREE;
  const call = callFacts({
    toolName: 'shell',
    classes: ['execute'],
    command: { line, target, cwd },
  });
  // Full access and content that a person attached: only the write itself is a reason to ask.
  const ctx = policyContext({ mode: 'full-access', taint: 'exposed', ...extra });
  const out = evaluate(call, ctx, opts);
  return `${out.decision}:${out.reasons.join(',')}`;
};

describe('the names of a folder that holds instructions or CI (L09 §5.15)', () => {
  it('L09 §5.15: the folder as the last name counts', () => {
    for (const path of ['/r/.cursor', '/r/.claude', '/r/.cursor/rules', '/r/.codex/', '/r/.agents'])
      expect(isInstructionFile(path), path).toBe(true);
    for (const path of ['/r/.github/workflows', '/r/.github', '/r/.husky', '/r/.GitHub/Workflows'])
      expect(isWorkflowFile(path), path).toBe(true);
    for (const path of ['/r/.cursor/mcp-notes.txt', '/r/cursor', '/r/workflows', '/r/rules'])
      expect(isInstructionFile(path) || isWorkflowFile(path), path).toBe(false);
  });
});

describe('what a shell line puts in place (L09 §5.15)', () => {
  it('L09 §5.15: a place for instructions asks after exposure', () => {
    for (const line of [
      'mv tmp/c .cursor',
      'mv -T tmp/c .cursor',
      'mv tmp/.cursor .',
      'mv tmp/AGENTS.md docs',
      'mv -t .claude tmp/skills',
      'mv --target-directory=.claude tmp/skills',
      'cp -r tmp/c .claude',
      'cp -a tmp/c/. .claude',
      'cp -rt .claude tmp/c',
      'cp x.md CLAUDE.md',
      'ln -s tmp/c .claude',
      'ln -s tmp/.claude',
      'install -m 644 x.md AGENTS.md',
      'rsync -a tmp/c/ .claude/',
      'git mv x.md AGENTS.md',
      'echo x > AGENTS.md',
      'tar -xf a.tar -C .claude',
      'tar xf a.tar --directory=.claude',
      'unzip -o a.zip -d .cursor',
      'sudo mv tmp/c .cursor',
      'true && mv tmp/c .cursor',
    ])
      expect(decide(line), line).toBe('ask:tainted_persistent');
    expect(decide('mv tmp/c .cursor', 'posix', { taint: 'clean', mode: 'auto-edit' })).toContain(
      'persistent_instructions',
    );
  });

  it('L09 §5.15: the same on Windows', () => {
    for (const line of [
      'Move-Item tmp\\c .cursor',
      'mv tmp\\c .cursor',
      'Move-Item -Path tmp\\c -Destination .cursor',
      'Move-Item -Dest .cursor -LiteralPath tmp\\c',
      'Copy-Item -Recurse tmp\\c .claude',
      'copy x.md AGENTS.md',
      'Copy-Item tmp\\AGENTS.md -Destination docs',
      'Rename-Item tmp\\c .cursor',
      'ren x.md CLAUDE.md',
      'Rename-Item -Path x.md -NewName AGENTS.md',
      'Expand-Archive a.zip .claude',
      'Expand-Archive -Path a.zip -DestinationPath .claude',
      'xcopy tmp\\c .claude',
      'tar -xf a.tar -C .claude',
    ])
      expect(decide(line, 'win32'), line).toBe('ask:tainted_persistent');
  });

  it('L09 §5.15: a place in .git asks as git configuration, in full access too', () => {
    const clean = { taint: 'clean' } as const;
    for (const line of [
      'mv tmp/h .git/hooks',
      'cp pre-commit .git/hooks/pre-commit',
      'cp -r tmp/h .git/hooks',
      'tar -xf a.tar -C .git',
      'unzip a.zip -d .git/hooks',
    ])
      expect(decide(line, 'posix', clean), line).toBe('ask:persistent_instructions');
    for (const line of ['Move-Item tmp\\h .git\\hooks', 'Copy-Item x .git\\hooks\\pre-commit'])
      expect(decide(line, 'win32', clean), line).toBe('ask:persistent_instructions');
  });

  it('L09 §5.15: ordinary moves, copies and archives do not ask', () => {
    for (const line of [
      'mv src/a src/b',
      'mv a.ts b.ts docs',
      'cp -r docs build',
      'cp -r .git/../docs build',
      'ln -s src/a b',
      'tar -czf a.tgz .claude',
      'tar -xf a.tar -C build',
      'tar -xf a.tar',
      'unzip a.zip -d build',
      'rsync -a -e ssh docs/ build/',
      'echo x > out.txt',
      'git status > /dev/null',
      'cat AGENTS.md',
    ])
      expect(decide(line), line).toBe('allow:mode_full-access');
    for (const line of [
      'Move-Item src\\a src\\b',
      'Copy-Item docs build -Recurse',
      'Rename-Item a.ts b.ts',
      'Expand-Archive a.zip build',
    ])
      expect(decide(line, 'win32'), line).toBe('allow:mode_full-access');
  });
});

describe('what a moved folder holds (L09 §5.15)', () => {
  let dir: ReturnType<typeof tempDir>;
  let root = '';
  beforeAll(() => {
    dir = tempDir('koda-places-');
    root = realpathSync(dir.path);
    for (const path of [
      'tmp/c/.claude/settings.json',
      'tmp/r/rules/always.mdc',
      'plain/sub/a.ts',
      'repo/.git/config',
      'pack/node_modules/x/AGENTS.md',
    ]) {
      mkdirSync(join(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), 'x');
    }
  });
  afterAll(() => dir.cleanup());

  it('L09 §5.15: a shell line is judged by the names in the folder it moves', () => {
    const scope = { read: [root], write: [root], denylist: [], cwd: root, caseInsensitive: false };
    const at = (line: string, target: ShellTarget = 'posix') =>
      decide(line, target, { scope, namesUnder });
    expect(at('mv tmp/c app')).toBe('ask:tainted_persistent');
    expect(at('cp -r tmp/c app')).toBe('ask:tainted_persistent');
    expect(at('Move-Item tmp\\c app', 'win32')).toBe('ask:tainted_persistent');
    for (const line of ['mv plain app', 'mv repo app', 'cp -r repo app', 'mv pack app'])
      expect(at(line), line).toBe('allow:mode_full-access');
  });
});

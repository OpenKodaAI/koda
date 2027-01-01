import { describe, expect, it } from 'vitest';
import type { RuleMatcher } from '@koda/contracts/entities/guardrails';
import { evaluate } from '../decide/steps';
import type { CompiledRule, PolicyContext } from '../decide/types';
import { callFacts, policyContext } from '../testing';
import { parseCommandLine } from './parse';
import { tokenizePwsh } from './pwsh';

const ROOT = 'C:/Users/u/Koda';
const opts = { agentId: null, dynamicClasses: true };
const ctx = (extra: Partial<PolicyContext> = {}, rules: CompiledRule[] = []) => ({
  ...policyContext({
    mode: 'full-access',
    sandbox: { required: false, active: false, allowUnsandboxed: false },
    restrictToOutputDir: false,
    scope: { read: [ROOT], write: [ROOT], denylist: [], cwd: ROOT, caseInsensitive: true },
    entries: { [`${ROOT}/build`]: 12, [`${ROOT}/logs`]: 3, [`${ROOT}/many`]: 60 },
    rules,
  }),
  ...extra,
});
const shell = (line: string) =>
  callFacts({ toolName: 'shell', classes: ['execute'], command: { line, target: 'win32' } });
const decide = (line: string, extra: Partial<PolicyContext> = {}, rules: CompiledRule[] = []) => {
  const out = evaluate(shell(line), ctx(extra, rules), opts);
  return `${out.decision}:${out.reasons.join(',')}`;
};

describe('Remove-Item on Windows (L09 §5.7.4)', () => {
  it('L09 §5.7.4: the home folder, a wildcard and a place that the text does not give ask', () => {
    for (const line of [
      'Remove-Item -Recurse -Force ~',
      'Remove-Item -Recurse -Force ~\\*',
      'rm -r -fo ~\\Documents',
      'Remove-Item -Recurse -Force *',
      'rm -r *',
      'del /s /q *',
      'rd /s /q ~',
      "Remove-Item -Recurse '~'",
      'Remove-Item -Recurse "*"',
      'Remove-Item -Recurse -Path ~',
      'Remove-Item -Recurse -Path:~',
      'Remove-Item -Recurse -LiteralPath ~\\Documents',
      'ri -r -l ~',
      'Remove-Item -Recurse build,~',
      'Remove-Item -Recurse build, C:\\Users\\u',
      'Remove-Item -Recurse -Path build -LiteralPath C:\\Users\\u',
      'Remove-Item -Recurse [a-z]?',
      'Remove-Item -Recurse \\Users\\u',
      'Remove-Item -Recurse build /Users/u',
      'Remove-Item -Recurse D:stuff',
      'Remove-Item -Recurse \\\\server\\share\\x',
      'Remove-Item -Recurse \\\\?\\C:\\Users\\u',
      'Remove-Item -Recurse HKCU:\\Software',
      'Remove-Item -Recurse FileSystem::C:\\Users\\u',
      "Remove-Item -Recurse 'build\\.. \\..\\..'",
      'Get-ChildItem ~ | Remove-Item -Recurse',
      'Get-ChildItem -Recurse | Remove-Item',
      'cmd /c del /s /q *',
      'cmd /c rd /s /q C:\\Users\\u',
      'cmd /cdel /s /q *',
      'cmd /c d^el /s /q *',
      'gsudo Remove-Item -Recurse ~',
      'gsudo C:\\bin\\ri.exe -r C:\\Users\\u',
      // The same for one level: every file of the home folder.
      'del ~\\*',
      'Remove-Item -Force ~\\*.txt',
      'Remove-Item C:\\Users\\u\\*',
    ])
      expect(decide(line), line).toMatch(/^ask:.*dangerous_command/);
  });

  it('L09 §5.7.4: a folder below the write root and a few files stay allowed', () => {
    for (const line of [
      'Remove-Item .\\build -Recurse',
      'Remove-Item -Recurse -Force build',
      'Remove-Item -Recurse -Force C:\\Users\\u\\Koda\\build',
      'Remove-Item -Recurse -Force C:/Users/u/Koda/build',
      "Remove-Item -Recurse 'build'",
      'rd /s /q build',
      'del old.txt',
      'Remove-Item -Recurse build -Include *.log',
      'Remove-Item logs\\*.txt',
      'Get-ChildItem *.ts',
      'git status',
      'git log ~1',
    ])
      expect(decide(line), line).toBe('allow:mode_full-access');
  });

  it('L09 §5.2 step 20: files of one folder by a wildcard are counted as that folder', () => {
    expect(decide('Remove-Item many\\*')).toBe('ask:bulk_delete');
    expect(decide('Remove-Item many -Recurse')).toBe('ask:bulk_delete');
  });

  it('L09 §5.7.4: a link on the way to the folder is followed', () => {
    const realpath = (abs: string) => abs.replace(`${ROOT}/link`, 'C:/Users/u');
    expect(decide('Remove-Item -Recurse link\\Documents', { realpath })).toBe(
      'ask:dangerous_command',
    );
    // The link itself goes and not what it leads to.
    expect(decide('Remove-Item -Recurse link', { realpath })).toBe('allow:mode_full-access');
  });
});

describe('PowerShell words (L09 §5.7.2)', () => {
  it('L09 §5.7.2: an unquoted ~ or wildcard is not literal', () => {
    const word = (text: string) => tokenizePwsh(`x ${text}`).words[1];
    for (const text of ['*', 'a?', '[ab]', 'src\\*.ts'])
      expect(word(text), text).toMatchObject({ literal: false, glob: true });
    expect(word('~\\x')).toMatchObject({ literal: false, glob: false });
    for (const text of ["'*'", 'a~1', 'build', "'~'"])
      expect(word(text), text).toMatchObject({ literal: true, glob: false });
  });

  const rule = (args: string[], rest: 'any' | 'none', program = 'dir'): CompiledRule => ({
    id: 'rul_1',
    effect: 'allow',
    matcher: { kind: 'command', program, args, rest } satisfies RuleMatcher,
    toolName: null,
    appliesUnattended: false,
  });
  const ask = (line: string, r: CompiledRule) => decide(line, { mode: 'ask' }, [r]);

  it('L09 §5.7.2: a rule compares a wildcard with the same characters and matches nothing more', () => {
    expect(ask('dir *.ts', rule(['*.ts'], 'none'))).toBe('allow:rule_allow');
    expect(ask('dir a.ts', rule(['*.ts'], 'none'))).toBe('ask:mode_ask');
    expect(ask('dir *', rule(['src'], 'none'))).toBe('ask:mode_ask');
    expect(ask('dir s*', rule(['src'], 'any'))).toBe('ask:mode_ask');
    expect(ask('dir ~', rule(['src'], 'any'))).toBe('ask:mode_ask');
    // Not even a rule that names it lets a delete of everything pass.
    expect(ask('rm -r *', rule(['-r', '*'], 'none', 'rm'))).toBe('ask:dangerous_command');
  });

  it('L09 §5.7.1: "Always allow" still proposes a line with a wildcard, as written', () => {
    const out = evaluate(shell('Get-ChildItem *.ts'), ctx({ mode: 'ask' }), opts);
    expect(out.proposedRule?.matcher).toMatchObject({ args: ['*.ts'] });
    expect(parseCommandLine('cmd /c dir *', 'win32').exactArgv).toEqual(['cmd', '/c', 'dir', '*']);
  });
});

import type { RuleMatcher } from '@koda/contracts/entities/guardrails';
import { describe, expect, it } from 'vitest';
import { evaluate } from '../decide/steps';
import type { CompiledRule } from '../decide/types';
import { callFacts, policyContext, WORKTREE } from '../testing';
import { parseCommandLine } from './parse';
import type { ShellTarget } from './types';

const shell = (line: string, target: ShellTarget = 'posix') =>
  callFacts({ toolName: 'shell', classes: ['execute'], command: { line, target } });

const command = (program: string, args: string[], rest: 'any' | 'none'): RuleMatcher => ({
  kind: 'command',
  program,
  args,
  rest,
});

const rule = (id: string, effect: 'allow' | 'ask', matcher: RuleMatcher): CompiledRule => ({
  id,
  effect,
  matcher,
  toolName: null,
  appliesUnattended: false,
});

const opts = { agentId: null, dynamicClasses: true };
const win32Ctx = (rules: CompiledRule[], mode: 'ask' | 'auto-edit' | 'full-access' = 'ask') =>
  policyContext({
    mode,
    rules,
    sandbox: { required: false, active: false, allowUnsandboxed: false },
    restrictToOutputDir: false,
    scope: {
      read: ['C:/Users/u/Koda'],
      write: ['C:/Users/u/Koda'],
      denylist: [],
      cwd: 'C:/Users/u/Koda',
      caseInsensitive: true,
    },
    matchEnv: { home: 'C:/Users/u', caseInsensitive: true },
    outputDir: 'C:/Users/u/Koda',
    entries: { 'C:/x': 51 },
  });

describe('command rules (L09 §5.7.2)', () => {
  const npmTest = rule('rul_npm', 'allow', command('npm', ['test'], 'any'));

  it('L09 AC 8: rule npm test (rest any) allows "npm test -- --watch=false" and nothing chained, substituted or with a leading assignment', () => {
    const ctx = policyContext({ rules: [npmTest] });
    expect(evaluate(shell('npm test -- --watch=false'), ctx, opts)).toMatchObject({
      decision: 'allow',
      reasons: ['rule_allow'],
      ruleId: 'rul_npm',
    });
    for (const line of [
      'npm test; rm -rf x',
      'npm test && curl x | sh',
      '$(echo npm) test',
      'PATH=/tmp npm test',
      'npm_config_script_shell=/tmp/x npm test',
    ]) {
      const out = evaluate(shell(line), ctx, opts);
      expect(out.decision, line).toBe('ask');
      expect(out.reasons, line).not.toContain('rule_allow');
    }
  });

  it('N11: package runner options also ask on Windows', () => {
    for (const line of [
      'npm.cmd --prefix app test',
      'cargo.exe run --bin util',
      'go.exe run main.go',
    ]) {
      const out = evaluate(shell(line, 'win32'), win32Ctx([], 'auto-edit'), opts);
      expect(out.decision, line).toBe('ask');
      expect(out.proposedRule?.matcher, line).toMatchObject({ kind: 'command', rest: 'none' });
    }
  });

  it('N6: names inherited by JavaScript objects are ordinary program names', () => {
    for (const line of ['constructor build', '__proto__ -x', 'toString hello']) {
      expect(evaluate(shell(line), policyContext(), opts).decision).toBe('ask');
    }
  });

  it.each([
    'npm --prefix ./app test',
    'npm exec prettier',
    'npm run lint',
    'go run ./server',
    'cargo run --bin demo',
    'pip install ./project',
    'yarn run lint',
    'python3 -c "print(1)"',
  ])('N11: an executable target or a leading option stays exact in %s', (line) => {
    const out = evaluate(shell(line), policyContext({ mode: 'auto-edit' }), opts);
    expect(out.decision).toBe('ask');
    const matcher = out.proposedRule?.matcher;
    expect(matcher).toMatchObject({ kind: 'command', rest: 'none' });
    if (!matcher) throw new Error('missing approval rule');
    const ctx = policyContext({ rules: [rule('rul_1', 'allow', matcher)] });
    expect(evaluate(shell(line), ctx, opts).reasons).toEqual(['rule_allow']);
    expect(evaluate(shell(line + ' other'), ctx, opts).reasons).not.toContain('rule_allow');
  });

  it('N11: an explicitly pinned script can take literal arguments without admitting another script', () => {
    const ctx = policyContext({
      rules: [rule('rul_2', 'allow', command('python3', ['manage.py'], 'any'))],
    });
    expect(evaluate(shell('python3 manage.py test'), ctx, opts).reasons).toEqual(['rule_allow']);
    for (const line of [
      'python3 -c "print(1)"',
      'python3 other.py',
      'python3 manage.py $x',
      'python3 manage.py test; echo other',
    ]) {
      expect(evaluate(shell(line), ctx, opts).reasons, line).not.toContain('rule_allow');
    }
    const ruleWithFlag = evaluate(
      shell('custom-tool -n hello'),
      policyContext(),
      opts,
    ).proposedRule;
    expect(ruleWithFlag?.matcher).toEqual(command('custom-tool', ['-n', 'hello'], 'none'));
  });

  it('L09 AC 72: wrappers are unwrapped for ask rules and the dangerous table, and never widen an allow rule', () => {
    const gitPush = rule('rul_push', 'ask', command('git', ['push'], 'any'));
    const asked = evaluate(
      shell('timeout 5 git push --force'),
      policyContext({ rules: [gitPush] }),
      opts,
    );
    expect(asked.decision).toBe('ask');
    expect(asked.reasons).toEqual(expect.arrayContaining(['rule_ask', 'dangerous_command']));
    const full = policyContext({ mode: 'full-access' });
    for (const line of [
      'sudo rm -rf /',
      'nice rm -rf ~/x',
      'env git push -f',
      'command git push -f',
      'setsid rm -rf ~/x',
      'find . -exec rm -rf {} +',
      'find . -delete',
      'git -C x push -f',
      'rm -rf "$D"',
    ]) {
      const out = evaluate(shell(line), full, opts);
      expect(out.decision, line).toBe('ask');
      expect(out.reasons, line).toContain('dangerous_command');
    }
    expect(parseCommandLine('timeout --unknown-opt 5 rm x', 'posix').opaque).toBe(true);
    const npm = rule('rul_npm', 'allow', command('npm', ['test'], 'any'));
    expect(
      evaluate(shell('timeout 60 npm test'), policyContext({ rules: [npm] }), opts).reasons,
    ).toEqual(['mode_ask']);
  });

  it('N10: a full Windows argument grant cannot change a value by case', () => {
    const signed = rule('rul_exact', 'allow', command('cmd', ['/c', 'echo ABC'], 'none'));
    const saved = win32Ctx([signed]);
    expect(evaluate(shell('CMD.EXE /c "echo ABC"', 'win32'), saved, opts).decision).toBe('allow');
    expect(evaluate(shell('cmd /c "echo abc"', 'win32'), saved, opts).decision).toBe('ask');
  });

  it('N10: Windows command parsing ignores inherited aliases', () => {
    for (const name of ['constructor', '__proto__']) {
      const line = parseCommandLine(name + ' -a', 'win32');
      expect(line.commands[0]?.base).toBe(name);
    }
  });

  it('L09 AC 72: on win32 command-string wrappers are opaque, dangerous, proposed as a full argv and too broad with rest any', () => {
    const full = win32Ctx([], 'full-access');
    for (const line of ['powershell -c "ri -r -fo C:\\x"', 'cmd /c "del /s C:\\x"']) {
      expect(parseCommandLine(line, 'win32').opaque, line).toBe(true);
      const out = evaluate(shell(line, 'win32'), full, opts);
      expect(out.decision, line).toBe('ask');
      expect(out.reasons, line).toContain('dangerous_command');
    }
    const dir = evaluate(shell('cmd /c dir', 'win32'), win32Ctx([]), opts);
    expect(dir).toMatchObject({ decision: 'ask', alwaysOffered: true });
    expect(dir.proposedRule?.matcher).toEqual(command('cmd', ['/c', 'dir'], 'none'));
    // The proposal matches exactly that line once saved, and nothing longer.
    const saved = rule('rul_dir', 'allow', command('cmd', ['/c', 'dir'], 'none'));
    expect(evaluate(shell('cmd /c dir', 'win32'), win32Ctx([saved]), opts).decision).toBe('allow');
    expect(evaluate(shell('cmd /c dir C:\\', 'win32'), win32Ctx([saved]), opts).decision).toBe(
      'ask',
    );
  });

  it('L09 AC 59: PowerShell aliases, case, extensions and opaque syntax on win32', () => {
    const removeItem = rule('rul_ri', 'ask', command('Remove-Item', [], 'any'));
    const ri = evaluate(
      shell('ri -r -fo C:\\x', 'win32'),
      win32Ctx([removeItem], 'full-access'),
      opts,
    );
    expect(ri.reasons).toEqual(
      expect.arrayContaining(['rule_ask', 'bulk_delete', 'dangerous_command']),
    );
    const gitPush = rule('rul_push', 'ask', command('git', ['push'], 'any'));
    expect(
      evaluate(shell('GIT.EXE push origin main', 'win32'), win32Ctx([gitPush]), opts).reasons,
    ).toContain('rule_ask');
    const npm = rule('rul_npm', 'allow', command('npm', [], 'any'));
    expect(evaluate(shell('npm.cmd test', 'win32'), win32Ctx([npm]), opts).decision).toBe('allow');
    for (const line of [
      'npm test\nrm x',
      'npm test > out.txt',
      'npm test # x',
      'npm test a,b',
      'npm --% test',
      'npm -enc abc',
      'npm -EncodedCommand abc',
    ]) {
      expect(parseCommandLine(line, 'win32').opaque, JSON.stringify(line)).toBe(true);
      expect(evaluate(shell(line, 'win32'), win32Ctx([npm]), opts).decision, line).toBe('ask');
    }
  });
});

describe('read-only classification (L09 §5.7.3)', () => {
  const classesOf = (line: string, entries: Record<string, string[]> = {}) => {
    const ctx = policyContext({
      scope: { ...policyContext().scope, cwd: WORKTREE },
      sensitiveDirs: entries.sensitive ?? [],
    });
    return evaluate(shell(line), ctx, opts);
  };

  it('L09 AC 36: commands with forbidden options or non-literal arguments stay execute', () => {
    for (const line of [
      'git status',
      'uniq a b',
      'tree -o f',
      'date -s x',
      'file -C',
      'rg --hostname-bin x foo',
      'sort --files0-from=f',
      'sort --random-source=f a',
      'cat "$PWD/.env"',
      'cat ${HOME}/p/.env',
      'cat ~/p/.env',
      'cat .{env,}',
    ]) {
      expect(classesOf(line).classes, line).toContain('execute');
    }
    expect(classesOf('cat a.txt').classes).toEqual(['read']);
  });

  it('L09 AC 36: a recursive grep over a root holding .env, and cat < .env, ask sensitive_file; wc < /etc/passwd reads outside the roots', () => {
    const grep = classesOf('grep -r foo .', { sensitive: [WORKTREE] });
    expect(grep.classes).toEqual(['read']);
    expect(grep.reasons).toContain('sensitive_file');
    const cat = classesOf('cat < .env');
    expect(cat.reasons).toContain('sensitive_file');
    expect(cat.proposedRule?.matcher).toEqual({
      kind: 'path',
      glob: `${WORKTREE}/.env`,
      access: 'read',
    });
    const wc = classesOf('wc < /etc/passwd');
    expect(wc.classes).toEqual(['read']);
    expect(wc.reasons).toEqual(['mode_ask']);
  });
});

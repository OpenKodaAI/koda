import type { RuleMatcher } from '@koda/contracts/entities/guardrails';
import { describe, expect, it } from 'vitest';
import { HOME } from '../testing';
import { hostMatches, validateRule, type RuleShape } from './matchers';

const env = { home: HOME, caseInsensitive: false };
const tools = { dynamicClasses: (name: string) => name === 'shell' || name === 'mcp_dynamic' };
const shape = (matcher: RuleMatcher, extra: Partial<RuleShape> = {}): RuleShape => ({
  effect: 'allow',
  matcher,
  toolName: null,
  appliesUnattended: false,
  ...extra,
});
const code = (fn: () => unknown): string | null => {
  try {
    fn();
    return null;
  } catch (error) {
    return (error as { code?: string }).code ?? 'unknown';
  }
};

describe('rule validation (L09 §5.7.1)', () => {
  it('L09 AC 10: rule.too_broad rejects host *, path ~/** and bash with rest any', () => {
    expect(code(() => validateRule(shape({ kind: 'host', host: '*' }), env, tools))).toBe(
      'rule.too_broad',
    );
    expect(
      code(() => validateRule(shape({ kind: 'path', glob: '~/**', access: 'read' }), env, tools)),
    ).toBe('rule.too_broad');
    for (const glob of ['/**', '/home/**', 'C:/**']) {
      expect(
        code(() => validateRule(shape({ kind: 'path', glob, access: 'write' }), env, tools)),
        glob,
      ).toBe('rule.too_broad');
    }
    const bash = shape({ kind: 'command', program: 'bash', args: [], rest: 'any' });
    expect(code(() => validateRule(bash, env, tools))).toBe('rule.too_broad');
  });

  it('L09 AC 72: a cmd rule with rest any is too broad; with the full argv and rest none it is valid', () => {
    const any = shape({ kind: 'command', program: 'cmd', args: ['/c'], rest: 'any' });
    expect(code(() => validateRule(any, env, tools))).toBe('rule.too_broad');
    const exact = shape({ kind: 'command', program: 'cmd', args: ['/c', 'dir'], rest: 'none' });
    expect(code(() => validateRule(exact, env, tools))).toBeNull();
  });

  it('N11: allow script arguments only after an explicit entry point', () => {
    const check = (program: string, args: string[]) =>
      code(() => validateRule(shape({ kind: 'command', program, args, rest: 'any' }), env, tools));
    expect(check('python3', ['manage.py'])).toBeNull();
    expect(check('/usr/bin/node', ['src/check.js'])).toBeNull();
    expect(check('npm', ['test'])).toBeNull();
    for (const [program, args] of [
      ['python3', []],
      ['python3', ['-c']],
      ['python3', ['--version']],
      ['node', ['--eval']],
      ['go', ['run']],
      ['cargo', ['run']],
      ['pip', ['install']],
      ['npm', ['exec']],
      ['yarn', ['run']],
      ['npm', ['--prefix', '/tmp/demo']],
    ] as const)
      expect(check(program, [...args]), program).toBe('rule.too_broad');
  });

  it('accepts narrow rules and refuses malformed ones', () => {
    expect(
      code(() =>
        validateRule(shape({ kind: 'path', glob: '~/src/app/**', access: 'write' }), env, tools),
      ),
    ).toBeNull();
    expect(code(() => validateRule(shape({ kind: 'host', host: 'Bad Host' }), env, tools))).toBe(
      'rule.invalid_matcher',
    );
    expect(code(() => validateRule(shape({ kind: 'tool' }), env, tools))).toBe(
      'rule.invalid_matcher',
    );
    expect(
      code(() => validateRule(shape({ kind: 'tool' }, { toolName: 'shell' }), env, tools)),
    ).toBe('rule.invalid_matcher');
    const unattendedAsk = shape(
      { kind: 'tool' },
      { effect: 'ask', toolName: 'run_tests', appliesUnattended: true },
    );
    expect(code(() => validateRule(unattendedAsk, env, tools))).toBe('rule.invalid_matcher');
  });

  it('host *.x matches subdomains only', () => {
    const m = { kind: 'host', host: '*.example.com' } as const;
    expect(hostMatches(m, 'api.example.com')).toBe(true);
    expect(hostMatches(m, 'example.com')).toBe(false);
    expect(hostMatches({ kind: 'host', host: 'example.com' }, 'example.com')).toBe(true);
  });
});

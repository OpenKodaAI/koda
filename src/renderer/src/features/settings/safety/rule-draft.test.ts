import { describe, expect, it } from 'vitest';
import type { GuardrailRule } from './types';
import { joinWords, newRuleDraft, ruleDraft, ruleFields, splitWords } from './rule-draft';

const rule = (patch: Partial<GuardrailRule>): GuardrailRule => ({
  id: 'rul_00000000000000000000000001',
  agentId: null,
  automationId: null,
  effect: 'allow',
  matcher: { kind: 'tool' },
  toolName: null,
  appliesUnattended: false,
  status: 'active',
  source: 'settings',
  enabled: true,
  matchCount: 0,
  lastMatchedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  preview: { key: 'x', params: {} },
  ...patch,
});

describe('words of a command', () => {
  it.each([
    [['git', 'push']],
    [['echo', 'two words', '']],
    [['say', `it's "fine"`]],
    [['C:\\Tools\\run.exe', '--a=b c']],
  ])('%j comes back as it was', (words) => {
    expect(splitWords(joinWords(words))).toEqual(words);
  });

  it('waits for the end of a quote', () => {
    expect(splitWords('echo "open')).toBeUndefined();
    expect(splitWords('  ')).toEqual([]);
  });
});

describe('ruleFields', () => {
  it.each<Partial<GuardrailRule>>([
    { matcher: { kind: 'command', program: 'npm', args: ['run', 'a b'], rest: 'any' } },
    { matcher: { kind: 'path', glob: '~/x/**', access: 'write' } },
    { matcher: { kind: 'literal_path', path: '/a/b c', scope: 'directory', access: 'delete' } },
    { matcher: { kind: 'host', host: '*.example.com' }, effect: 'ask' },
    { matcher: { kind: 'tool' }, toolName: 'web_fetch', appliesUnattended: true },
    {
      matcher: { kind: 'recipient', integrationId: 'slack', accountId: 'acc_1', target: 'C1' },
      agentId: 'agt_00000000000000000000000001',
    },
  ])('an unchanged rule stays the same: %j', (patch) => {
    const stored = rule(patch);
    const { matcher, effect, agentId, toolName, appliesUnattended } = stored;
    expect(ruleFields(ruleDraft(stored), stored)).toEqual({
      matcher,
      effect,
      agentId,
      toolName,
      appliesUnattended,
    });
  });

  it('L09 §5.7: only a rule that allows can hold while nobody is there', () => {
    const draft = { ...newRuleDraft(), command: 'npm test', unattended: true };
    expect(ruleFields({ ...draft, effect: 'ask' })?.appliesUnattended).toBe(false);
    expect(ruleFields({ ...draft, effect: 'allow' })?.appliesUnattended).toBe(true);
  });

  it('is not ready while something is missing', () => {
    expect(ruleFields(newRuleDraft())).toBeUndefined();
    expect(ruleFields({ ...newRuleDraft(), kind: 'tool' })).toBeUndefined();
  });
});

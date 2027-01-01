import { RuleMatcherSchema, type RuleMatcher } from '@koda/contracts/entities/guardrails';
import { describe, expect, it } from 'vitest';
import { classCall, callFacts, OUT, policyContext } from '../testing';
import { evaluate } from './steps';
import type { CompiledRule } from './types';

/** Allow rules cover every part of a call (adv-m3 guardrails #19). */

const opts = { agentId: null, dynamicClasses: false };
const allow = (id: string, matcher: RuleMatcher): CompiledRule => ({
  id,
  effect: 'allow',
  matcher,
  toolName: null,
  appliesUnattended: false,
});
const recipient = { integrationId: 'slack', accountId: 'acc_1', target: 'C1' };

describe('allow rules cover the whole call (adv-m3 guardrails #19)', () => {
  it('a recipient rule does not allow the paths of the same call', () => {
    const rules = [allow('rul_r', { kind: 'recipient', ...recipient })];
    const ctx = policyContext({ rules, knownRecipients: ['C1'] });
    const bare = classCall(['send'], { recipient });
    expect(evaluate(bare, ctx, opts).reasons).toEqual(['rule_allow']);
    const withFile = classCall(['send', 'read'], {
      recipient,
      paths: [{ path: '/srv/other/secret.txt', access: 'read' }],
    });
    expect(evaluate(withFile, ctx, opts).reasons).not.toContain('rule_allow');
  });

  it('a write grant does not allow a delete, which proposes a separate directory grant', () => {
    const rules = [allow('rul_w', { kind: 'path', glob: `${OUT}/**`, access: 'write' })];
    const del = classCall(['write', 'delete'], {
      fileTool: true,
      paths: [{ path: `${OUT}/a.txt`, access: 'delete' }],
    });
    const out = evaluate(del, policyContext({ rules }), opts);
    expect(out.decision).toBe('ask');
    expect(out.reasons).not.toContain('rule_allow');
    expect(out.alwaysOffered).toBe(true);
    expect(out.proposedRule?.matcher).toEqual({
      kind: 'path',
      glob: `${OUT}/**`,
      access: 'delete',
    });
  });

  it('N11: a deletion grant and an explicit request remain independent of reads and writes', () => {
    const matcher = RuleMatcherSchema.parse({
      kind: 'path',
      glob: `${OUT}/docs/**`,
      access: 'delete',
    });
    const path = `${OUT}/docs/file.md`;
    const del = classCall(['delete'], { fileTool: true, paths: [{ path, access: 'delete' }] });
    const grant = allow('rul_d', matcher);
    const rules = [grant];
    const ctx = policyContext({ rules });
    expect(evaluate(del, ctx, opts).reasons).toEqual(['rule_allow']);
    for (const access of ['read', 'write'] as const) {
      const other = classCall([access], { fileTool: true, paths: [{ path, access }] });
      expect(evaluate(other, ctx, opts).reasons).not.toContain('rule_allow');
      expect(
        evaluate(other, policyContext({ rules: [{ ...grant, effect: 'ask' }] }), opts).reasons,
      ).not.toContain('rule_ask');
    }
    const sibling = {
      ...del,
      paths: [{ path: `${OUT}/docs2/file.md`, access: 'delete' as const }],
    };
    expect(evaluate(sibling, ctx, opts).reasons).not.toContain('rule_allow');
    for (const access of ['write', 'delete'] as const) {
      const ask = allow('rul_a', { kind: 'path', glob: `${OUT}/docs/**`, access });
      const strict = policyContext({ rules: [grant, { ...ask, effect: 'ask' }] });
      expect(evaluate(del, strict, opts).reasons).toContain('rule_ask');
    }
    expect(evaluate({ ...del, deleteCount: 51 }, ctx, opts).reasons).toContain('bulk_delete');
    expect(
      evaluate({ ...del, paths: [...del.paths, { path, access: 'write' }] }, ctx, opts)
        .proposedRule,
    ).toBeNull();
  });

  it.each(['docs?', 'docs*'])('N11: a delete under %s does not grant a matching sibling', (dir) => {
    const call = (directory: string) =>
      classCall(['write', 'delete'], {
        fileTool: true,
        paths: [{ path: `${OUT}/${directory}/old.md`, access: 'delete' }],
      });
    const proposed = evaluate(call(dir), policyContext(), opts).proposedRule;
    const matcher = RuleMatcherSchema.parse(proposed?.matcher);
    const ctx = policyContext({ rules: [allow('rul_literal', matcher)] });
    expect(evaluate(call(dir), ctx, opts).reasons).toEqual(['rule_allow']);
    expect(evaluate(call('docsA'), ctx, opts).reasons).not.toContain('rule_allow');
    expect(evaluate(call(dir + '/drafts'), ctx, opts).reasons).toEqual(['rule_allow']);
  });

  it('a literal POSIX backslash in a name is not a directory separator', () => {
    const call = (directory: string) =>
      classCall(['write', 'delete'], {
        fileTool: true,
        paths: [{ path: `${OUT}/${directory}/old.md`, access: 'delete' }],
      });
    const proposed = evaluate(call('docs\\one'), policyContext(), opts).proposedRule;
    const matcher = RuleMatcherSchema.parse(proposed?.matcher);
    const ctx = policyContext({ rules: [allow('rul_literal', matcher)] });
    expect(evaluate(call('docs\\one'), ctx, opts).reasons).toEqual(['rule_allow']);
    expect(evaluate(call('docs/one'), ctx, opts).reasons).not.toContain('rule_allow');
  });

  it('a sensitive read of a literal wildcard name grants only that file', () => {
    const call = (dir: string) =>
      classCall(['read'], {
        toolName: 'read_file',
        fileTool: true,
        paths: [{ path: `${OUT}/${dir}/.env`, access: 'read' }],
      });
    const proposed = evaluate(
      call('docs*'),
      policyContext({ mode: 'full-access' }),
      opts,
    ).proposedRule;
    const matcher = RuleMatcherSchema.parse(proposed?.matcher);
    const ctx = policyContext({ mode: 'full-access', rules: [allow('rul_literal', matcher)] });
    expect(evaluate(call('docs*'), ctx, opts).decision).toBe('allow');
    expect(evaluate(call('docsA'), ctx, opts).reasons).toContain('sensitive_file');
  });

  it('step 5 denies a shell redirection outside the write roots; stream targets are not files', () => {
    const shell = (line: string) =>
      callFacts({
        toolName: 'shell',
        classes: ['execute', 'write'],
        command: { line, target: 'posix' },
      });
    const ctx = policyContext({ mode: 'full-access' });
    expect(evaluate(shell('echo x > /etc/cron.d/x'), ctx, opts)).toMatchObject({
      decision: 'deny',
      reasons: ['outside_scope'],
    });
    expect(evaluate(shell('make 2> /dev/stderr'), ctx, opts).decision).toBe('allow');
  });
});

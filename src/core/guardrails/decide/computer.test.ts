import type { ToolClass } from '@koda/contracts/entities/tool';
import { describe, expect, it } from 'vitest';
import { classCall, policyContext, type ContextOverrides } from '../testing';
import { evaluate } from './steps';
import type { CallFacts, CompiledRule, ComputerFacts } from './types';

const ASKS: ComputerFacts = { askAlways: false, granted: false, grantOffered: true };
const GRANTED: ComputerFacts = { ...ASKS, granted: true };
const ALWAYS: ComputerFacts = { askAlways: true, granted: true, grantOffered: true };

const run = (
  computer: ComputerFacts | undefined,
  ctx: ContextOverrides = {},
  classes: readonly ToolClass[] = ['computer'],
  call: Partial<CallFacts> = {},
) =>
  evaluate(
    classCall(classes, {
      toolName: 'browser_click',
      ...(computer ? { computer } : {}),
      ...call,
    }),
    policyContext(ctx),
    { agentId: null, dynamicClasses: false },
  );

const allowAll: CompiledRule = {
  id: 'rul_1',
  effect: 'allow',
  matcher: { kind: 'tool' },
  toolName: 'browser_click',
  appliesUnattended: true,
};
const OFF = { send: false, spend: false, delete: false, publish: false };

describe('actions of a page or a screen (L23 §5.5)', () => {
  it('L23 AC 10: the first action asks in every mode, and only that question offers the session', () => {
    for (const mode of ['ask', 'auto-edit', 'full-access'] as const) {
      expect(run(ASKS, { mode })).toMatchObject({
        decision: 'ask',
        reasons: ['first_use'],
        sessionOffered: true,
        alwaysOffered: false,
        proposedRule: null,
      });
      expect(run(GRANTED, { mode })).toMatchObject({
        decision: 'allow',
        reasons: ['session_grant'],
      });
      expect(run(ALWAYS, { mode })).toMatchObject({
        decision: 'ask',
        reasons: ['computer_action'],
        sessionOffered: false,
      });
    }
  });

  it('L23 AC 10: an answer for another site is no first use, and no saved rule covers a page', () => {
    // The tool was used before and has a rule. Neither says anything about this site.
    const known = { firstUse: true, rules: [allowAll], mode: 'full-access' } as const;
    expect(run(ASKS, known)).toMatchObject({ decision: 'ask', reasons: ['first_use'] });
    expect(run(undefined, known).decision).toBe('allow');
  });

  it('L23 AC 9: a class from a word asks when its flag is off, and other tools stay denied', () => {
    for (const cls of ['send', 'spend', 'delete', 'publish'] as const) {
      const asked = run(ALWAYS, { flags: OFF }, ['computer', cls]);
      expect(asked).toMatchObject({ decision: 'ask', sessionOffered: false });
      expect(asked.reasons).toContain(`flag_${cls}`);
      expect(run(undefined, { flags: OFF }, ['computer', cls])).toMatchObject({
        decision: 'deny',
        reasons: [`flag_${cls}`],
      });
      // Facts of a page do not open the flag for a call that is no action of it.
      expect(run(GRANTED, { flags: OFF }, [cls]).decision).toBe('deny');
    }
  });

  it('L23 §5.5: what L09 denies stays denied with a grant', () => {
    const denied = (ctx: ContextOverrides, call: Partial<CallFacts> = {}) =>
      run(GRANTED, ctx, ['computer'], call);
    expect(denied({ killEngaged: true })).toMatchObject({ decision: 'deny', reasons: ['killed'] });
    expect(denied({ mode: 'plan' })).toMatchObject({ decision: 'deny', reasons: ['mode_plan'] });
    expect(denied({}, { notExposed: true })).toMatchObject({
      decision: 'deny',
      reasons: ['not_exposed'],
    });
    expect(denied({}, { audienceRefused: true })).toMatchObject({
      decision: 'deny',
      reasons: ['audience'],
    });
    expect(denied({ rules: [{ ...allowAll, effect: 'ask' }] })).toMatchObject({
      decision: 'ask',
      reasons: ['rule_ask'],
      sessionOffered: false,
    });
  });

  it('L23 AC 10: a taint from another source and an unattended run ask in spite of a grant', () => {
    const own = { computerOwnObservationOnly: true };
    const tainted = { taint: 'tainted' } as const;
    expect(run(GRANTED, tainted, ['computer'], own).decision).toBe('allow');
    expect(run(GRANTED, tainted)).toMatchObject({
      decision: 'ask',
      reasons: ['tainted_sensitive'],
      sessionOffered: false,
    });
    expect(run(GRANTED, { unattended: true, rules: [allowAll] }, ['computer'], own)).toMatchObject({
      decision: 'ask',
      reasons: ['unattended_sensitive'],
      sessionOffered: false,
    });
  });

  it('L23 §5.5: a grant of a site answers for its new addresses only', () => {
    const open = (computer: ComputerFacts, ctx: ContextOverrides = {}) =>
      run(computer, { mode: 'full-access', taint: 'tainted', ...ctx }, ['read', 'network'], {
        toolName: 'browser_open',
        urls: ['https://shop.example/a?b=c'],
      });
    expect(open(ASKS)).toMatchObject({
      decision: 'ask',
      reasons: ['tainted_new_url'],
      sessionOffered: true,
    });
    expect(open(GRANTED).decision).toBe('allow');
    expect(open(ALWAYS)).toMatchObject({ decision: 'ask', sessionOffered: false });
    expect(
      open(GRANTED, { rules: [{ ...allowAll, effect: 'ask', toolName: 'browser_open' }] }),
    ).toMatchObject({ decision: 'ask', reasons: ['rule_ask'], sessionOffered: false });
    expect(open(GRANTED, { unattended: true }).reasons).toEqual(['tainted_new_url']);
  });

  it('L23 §5.5: an action outside the folder of the run stays refused', () => {
    const paths = [{ path: '/etc/passwd', access: 'write' as const }];
    expect(run(GRANTED, {}, ['computer', 'write'], { paths })).toMatchObject({ decision: 'deny' });
  });
});

import { expect, it } from 'vitest';
import type { ToolClass } from '@koda/contracts/entities/tool';
import type { CompiledRule } from '../decide/types';
import { evaluate } from '../decide/steps';
import type { IntegrationDecision } from '../ports';
import { classCall, policyContext, runFacts } from '../testing';
import { integrationCall } from './integration';

/** The recipient that the person chose for one automation (L09 §5.14). */

const recipient = { integrationId: 'slack', accountId: 'acc_1', target: 'C0ENG' };
const rule: CompiledRule = {
  id: 'rul_1',
  effect: 'allow',
  matcher: { kind: 'recipient', ...recipient } as CompiledRule['matcher'],
  toolName: null,
  appliesUnattended: true,
  ofAutomation: true,
};
const grant = { access: 'write', askFirst: false, replyInPlace: false } as const;

function decide(
  classes: readonly ToolClass[],
  over: { rule?: Partial<CompiledRule>; decision?: Partial<IntegrationDecision> } = {},
) {
  const call = classCall(classes);
  const ctx = policyContext({
    mode: 'auto-edit',
    unattended: true,
    taint: 'tainted',
    grant,
    rules: [{ ...rule, ...over.rule }],
  });
  const facts = runFacts({ automation: { id: 'aut_1', urls: ['https://board.example/eng'] } });
  integrationCall(call, { grant, classes, recipient, plain: true, ...over.decision }, facts, ctx);
  return evaluate(call, ctx, { agentId: null, dynamicClasses: false }).decision;
}

it('L09 AC 39: the chosen recipient frees a message, and nothing that spends, publishes or deletes', () => {
  expect(decide(['network', 'send'])).toBe('allow');
  for (const other of ['spend', 'publish', 'delete', 'execute'] as const) {
    expect(decide(['network', other]), other).not.toBe('allow');
    // A message that does this as well is held to the stricter of the two.
    expect(decide(['network', 'send', other]), `send and ${other}`).not.toBe('allow');
  }
});

it('L09 AC 39: only that recipient, by the rule of this automation, with content that is known', () => {
  const send = ['network', 'send'] as const;
  const other = { ...recipient, target: 'C0GENERAL' };
  expect(decide(send, { decision: { recipient: other } })).toBe('ask');
  expect(decide(send, { rule: { ofAutomation: false } })).toBe('ask');
  expect(decide(send, { rule: { appliesUnattended: false } })).toBe('ask');
  expect(decide(send, { rule: { toolName: 'fixture_other' } })).toBe('ask');
  expect(decide(send, { decision: { plain: false } })).toBe('ask');
  expect(decide(send, { decision: { urls: ['https://board.example/eng'] } })).toBe('allow');
  expect(decide(send, { decision: { urls: ['https://evil.example/x'] } })).toBe('ask');
});

import type { InputOf, OutputOf } from '@/services';

export type GuardrailRule = OutputOf<'guardrails.rules'>['items'][number];
export type RuleFields = InputOf<'guardrails.createRule'>['rule'];
export type RuleMatcher = GuardrailRule['matcher'];
export type EgressHost = OutputOf<'guardrails.egress'>['items'][number];
export type Budget = OutputOf<'guardrails.budgets'>[number];
export type GuardrailsState = OutputOf<'guardrails.state'>;
export type GuardrailLimits = GuardrailsState['limits'];

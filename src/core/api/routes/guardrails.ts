import type {
  DecisionAuditRow,
  DecisionExplain,
  EgressHost,
  EnforcementView,
  GuardrailRule,
  RuleFields,
} from '@koda/contracts/entities/guardrails';
import type { Principal } from '@koda/contracts/principal';
import type { setAllowUnsandboxed } from '@koda/contracts/rpc/guardrails';
import type * as z from 'zod';
import type { RpcContext } from '../context';
import type { IntegrityFacade } from '../../secrets';
import { notImplemented, type Implementer, type MaybePromise } from './shared';
import { safetyRoutes, type SafetyFacade } from './approvals';

export type { IntegrityFacade };

/**
 * Package P (L09 §5.10): `guardrails.setAllowUnsandboxed` over `core/sandbox`'s unsandboxed
 * targets. Its result is G's `guardrails.state`, so compose builds it only once that reader exists;
 * `undefined` keeps the stub.
 */
export interface SandboxFacade {
  setAllowUnsandboxed(
    input: z.output<NonNullable<(typeof setAllowUnsandboxed)['~orpc']['inputSchema']>>,
    context: RpcContext,
  ): Promise<z.input<NonNullable<(typeof setAllowUnsandboxed)['~orpc']['outputSchema']>>>;
}

// --- Package G (policy): facade and handlers. Package A's live in their own block below. ---

/** `updateRule`'s partial fields (each may be absent or `undefined`). */
export type RulePatch = { [K in keyof RuleFields]?: RuleFields[K] | undefined };
type Page<T> = { items: T[]; nextCursor: string | null };
type Command<T> = MaybePromise<{ value: T; changeSeq: number }>;
type AddEgressHostInput = {
  host: string;
  class: EgressHost['class'];
  scope: EgressHost['scope'];
  scopeId?: string | undefined;
};

/** G (L09 §3.1–§3.2): rules, egress lists, explain, audit, enforcement and file taint. */
export interface GuardrailsPolicyFacade {
  rules(input: {
    agentId?: string | undefined;
    automationId?: string | undefined;
    cursor?: string | undefined;
  }): Page<GuardrailRule>;
  egress(input: {
    scope?: EgressHost['scope'] | undefined;
    scopeId?: string | undefined;
    cursor?: string | undefined;
  }): Page<EgressHost>;
  enforcement(agentId: string, hostId: string | undefined, sessionId?: string): EnforcementView;
  explain(sessionId: string, toolName: string, args: Record<string, unknown>): DecisionExplain;
  audit(input: {
    runId?: string | undefined;
    agentId?: string | undefined;
    from?: string | undefined;
    to?: string | undefined;
    cursor?: string | undefined;
  }): Page<DecisionAuditRow>;
  createRule(rule: RuleFields, by: Principal): Command<GuardrailRule>;
  updateRule(ruleId: string, rule: RulePatch, by: Principal): Command<GuardrailRule>;
  deleteRule(ruleId: string, by: Principal): Command<{ ok: true }>;
  confirmRule(
    ruleId: string,
    accept: boolean,
    by: Principal,
  ): Command<GuardrailRule | { ok: true }>;
  addEgressHost(input: AddEgressHostInput, by: Principal): Command<{ ok: true }>;
  removeEgressHost(input: AddEgressHostInput, by: Principal): Command<{ ok: true }>;
  clearFileTaint(path: string, hostId: string | undefined, by: Principal): Command<{ ok: true }>;
}

function policyRoutes(os: Implementer, p: GuardrailsPolicyFacade | undefined) {
  const g = os.guardrails;
  if (!p) {
    return {
      rules: g.rules.handler(notImplemented('guardrails.rules')),
      egress: g.egress.handler(notImplemented('guardrails.egress')),
      enforcement: g.enforcement.handler(notImplemented('guardrails.enforcement')),
      explain: g.explain.handler(notImplemented('guardrails.explain')),
      audit: g.audit.handler(notImplemented('guardrails.audit')),
      createRule: g.createRule.handler(notImplemented('guardrails.createRule')),
      updateRule: g.updateRule.handler(notImplemented('guardrails.updateRule')),
      deleteRule: g.deleteRule.handler(notImplemented('guardrails.deleteRule')),
      confirmRule: g.confirmRule.handler(notImplemented('guardrails.confirmRule')),
      addEgressHost: g.addEgressHost.handler(notImplemented('guardrails.addEgressHost')),
      removeEgressHost: g.removeEgressHost.handler(notImplemented('guardrails.removeEgressHost')),
      clearFileTaint: g.clearFileTaint.handler(notImplemented('guardrails.clearFileTaint')),
    };
  }
  return {
    rules: g.rules.handler(({ input }) => p.rules(input)),
    egress: g.egress.handler(({ input }) => p.egress(input)),
    enforcement: g.enforcement.handler(({ input }) =>
      p.enforcement(input.agentId, input.hostId, input.sessionId),
    ),
    explain: g.explain.handler(({ input }) =>
      p.explain(input.sessionId, input.toolName, input.args),
    ),
    audit: g.audit.handler(({ input }) => p.audit(input)),
    createRule: g.createRule.handler(({ input, context }) =>
      p.createRule(input.rule, context.principal),
    ),
    updateRule: g.updateRule.handler(({ input, context }) =>
      p.updateRule(input.ruleId, input.rule, context.principal),
    ),
    deleteRule: g.deleteRule.handler(({ input, context }) =>
      p.deleteRule(input.ruleId, context.principal),
    ),
    confirmRule: g.confirmRule.handler(({ input, context }) =>
      p.confirmRule(input.ruleId, input.accept, context.principal),
    ),
    addEgressHost: g.addEgressHost.handler(({ input, context }) =>
      p.addEgressHost(input, context.principal),
    ),
    removeEgressHost: g.removeEgressHost.handler(({ input, context }) =>
      p.removeEgressHost(input, context.principal),
    ),
    clearFileTaint: g.clearFileTaint.handler(({ input, context }) =>
      p.clearFileTaint(input.path, input.hostId, context.principal),
    ),
  };
}

// --- end package G ---

/**
 * Packages G, A, P and M (L09 M3): `guardrails.*` and `approvals.*`, served by `core/guardrails`
 * (`setAllowUnsandboxed` by P's sandbox, `reviewIntegrity` by M's row MAC). Frozen as
 * `rpc.not_found` stubs; each package replaces its own procedures and adds its facade to
 * `ModuleFacades` in `router.ts` (see m3-team-brief for the split).
 */
export function guardrailsRoutes(
  os: Implementer,
  policy?: GuardrailsPolicyFacade,
  sandbox?: SandboxFacade,
  safety?: SafetyFacade,
  integrity?: IntegrityFacade,
) {
  const g = os.guardrails;
  const a = os.approvals;
  // Package A (`./approvals.ts`): spread last in each namespace, so it replaces only A's stubs.
  const own = safetyRoutes(os, safety);
  return {
    guardrails: {
      ...policyRoutes(os, policy),
      state: g.state.handler(notImplemented('guardrails.state')),
      budgets: g.budgets.handler(notImplemented('guardrails.budgets')),
      setBudget: g.setBudget.handler(notImplemented('guardrails.setBudget')),
      removeBudget: g.removeBudget.handler(notImplemented('guardrails.removeBudget')),
      setLimits: g.setLimits.handler(notImplemented('guardrails.setLimits')),
      setAllowUnsandboxed: sandbox
        ? g.setAllowUnsandboxed.handler(({ input, context }) =>
            sandbox.setAllowUnsandboxed(input, context),
          )
        : g.setAllowUnsandboxed.handler(notImplemented('guardrails.setAllowUnsandboxed')),
      engageKillSwitch: g.engageKillSwitch.handler(notImplemented('guardrails.engageKillSwitch')),
      releaseKillSwitch: g.releaseKillSwitch.handler(
        notImplemented('guardrails.releaseKillSwitch'),
      ),
      // Package M (L09 §5.19, L03 §5.14 item 4).
      reviewIntegrity: integrity
        ? g.reviewIntegrity.handler(({ input, context }) =>
            integrity.reviewIntegrity(input, context.principal),
          )
        : g.reviewIntegrity.handler(notImplemented('guardrails.reviewIntegrity')),
      ...own.guardrails, // package A
    },
    approvals: {
      list: a.list.handler(notImplemented('approvals.list')),
      get: a.get.handler(notImplemented('approvals.get')),
      answer: a.answer.handler(notImplemented('approvals.answer')),
      retry: a.retry.handler(notImplemented('approvals.retry')),
      continueWithout: a.continueWithout.handler(notImplemented('approvals.continueWithout')),
      ...own.approvals, // package A
    },
  };
}

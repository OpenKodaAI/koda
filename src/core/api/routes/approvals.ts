import type {
  Approval,
  ApprovalAnswer,
  ApprovalKind,
  ApprovalState,
} from '@koda/contracts/entities/approval';
import type {
  Budget,
  BudgetBasis,
  BudgetScope,
  GuardrailLimits,
  GuardrailsState,
  RuleFields,
} from '@koda/contracts/entities/guardrails';
import type { UserVerification } from '@koda/contracts/entities/remote';
import type { Principal } from '@koda/contracts/principal';
import type { Implementer, MaybePromise } from './shared';

/**
 * Package A (L09 §3.1–§3.2): `approvals.*` and the budget, limit and kill-switch procedures of
 * `guardrails.*` (`state`, `budgets`, `setBudget`, `removeBudget`, `setLimits`,
 * `engageKillSwitch`, `releaseKillSwitch`). The facade is structural: `core/guardrails`'
 * approvals, budgets, limits and kill-switch services satisfy it as they are. `guardrailsRoutes`
 * spreads these handlers over its stubs, so procedures of package G stay G's.
 *
 * Access is the interceptor's (`guardrails-meta.ts`): `approvals.answer` / `retry` read the row's
 * `answerable_by` through the `approvals.*` access loader and fail closed without one;
 * `releaseKillSwitch` is local-only, `engageKillSwitch` remote-allowed.
 */

type Result<T> = { value: T; changeSeq: number };

export interface SafetyFacade {
  approvals: {
    list(
      input: {
        state: ApprovalState;
        kind?: ApprovalKind | undefined;
        sessionId?: string | undefined;
        cursor?: string | undefined;
      },
      viewer: Principal,
    ): { items: Approval[]; nextCursor: string | null };
    get(approvalId: string, viewer: Principal): Approval;
    answer(
      input: {
        approvalId: string;
        answer: ApprovalAnswer;
        ruleEdit?: RuleFields | undefined;
        clickAt?: number | undefined;
        userVerification?: UserVerification | undefined;
      },
      principal: Principal,
    ): Promise<{
      approval: Approval;
      ruleCreated: boolean;
      warning?: 'memory.pin_limit';
      changeSeq: number;
    }>;
    retry(approvalId: string, principal: Principal): MaybePromise<Result<Approval | { ok: true }>>;
    continueWithout(approvalId: string, principal: Principal): MaybePromise<Result<{ ok: true }>>;
  };
  budgets: {
    list(input: { agentId?: string | undefined }): Budget[];
    set(
      input: {
        scope: BudgetScope;
        agentId?: string | undefined;
        limitMicroUsd: number;
        limitTokens?: number | null | undefined;
        basis?: BudgetBasis | undefined;
        warnRatio?: number | undefined;
        enabled?: boolean | undefined;
      },
      principal: Principal,
    ): MaybePromise<Result<Budget>>;
    remove(budgetId: string, principal: Principal): MaybePromise<Result<{ ok: true }>>;
  };
  limits: {
    set(
      input: { [K in keyof GuardrailLimits]?: number | undefined },
      principal: Principal,
    ): MaybePromise<Result<GuardrailLimits>>;
  };
  killSwitch: {
    state(): GuardrailsState;
    engage(principal: Principal): MaybePromise<Result<GuardrailsState>>;
    release(principal: Principal): MaybePromise<Result<GuardrailsState>>;
  };
}

/** Drops `idempotencyKey` (the interceptor handles it) from a command input. */
function fields<T extends Record<string, unknown>>(input: T): Omit<T, 'idempotencyKey'> {
  const { idempotencyKey: _key, ...rest } = input;
  return rest;
}

/** The handlers package A serves, or none while its facade is absent (the stubs stay). */
export function safetyRoutes(os: Implementer, safety: SafetyFacade | undefined) {
  if (!safety) return { guardrails: {}, approvals: {} };
  const g = os.guardrails;
  const a = os.approvals;
  const s = safety;
  return {
    guardrails: {
      state: g.state.handler(() => s.killSwitch.state()),
      budgets: g.budgets.handler(({ input }) => s.budgets.list(input)),
      setBudget: g.setBudget.handler(({ input, context }) =>
        s.budgets.set(fields(input), context.principal),
      ),
      removeBudget: g.removeBudget.handler(({ input, context }) =>
        s.budgets.remove(input.budgetId, context.principal),
      ),
      setLimits: g.setLimits.handler(({ input, context }) =>
        s.limits.set(fields(input), context.principal),
      ),
      engageKillSwitch: g.engageKillSwitch.handler(({ context }) =>
        s.killSwitch.engage(context.principal),
      ),
      releaseKillSwitch: g.releaseKillSwitch.handler(({ context }) =>
        s.killSwitch.release(context.principal),
      ),
    },
    approvals: {
      list: a.list.handler(({ input, context }) => s.approvals.list(input, context.principal)),
      get: a.get.handler(({ input, context }) =>
        s.approvals.get(input.approvalId, context.principal),
      ),
      answer: a.answer.handler(async ({ input, context }) => {
        const out = await s.approvals.answer(
          {
            approvalId: input.approvalId,
            answer: input.answer,
            ...(input.ruleEdit === undefined ? {} : { ruleEdit: input.ruleEdit }),
            clickAt: input.clickAt,
            userVerification: input.userVerification,
          },
          context.principal,
        );
        return {
          value: {
            ...out.approval,
            ruleCreated: out.ruleCreated,
            ...(out.warning ? { warning: out.warning } : {}),
          },
          changeSeq: out.changeSeq,
        };
      }),
      retry: a.retry.handler(({ input, context }) =>
        s.approvals.retry(input.approvalId, context.principal),
      ),
      continueWithout: a.continueWithout.handler(({ input, context }) =>
        s.approvals.continueWithout(input.approvalId, context.principal),
      ),
    },
  };
}

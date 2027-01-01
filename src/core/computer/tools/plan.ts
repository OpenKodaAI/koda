import type { ToolClass } from '@koda/contracts/entities/tool';
import type { ComputerActionClass, ComputerKind } from '@koda/contracts/views/computer';
import type { Recheck, ToolCtx, ToolResult } from '../../tools';
import { riskOf } from '../facts/classify';
import type { Escalation } from '../facts/words';
import type { ActionStep, ComputerAction } from '../ports';

/** What the plan gets once L09 allowed it and the session is ready. */
export interface Performing {
  ctx: ToolCtx;
  step: ActionStep;
  /** L09 decides again, with the addresses that came up since. Call it right before the act. */
  check: Recheck;
}

/** One call with everything that L09 and the person need to know, before anything happens. */
export interface Plan {
  kind: ComputerKind;
  class: ComputerActionClass;
  /** For the session log: no text of a page and nothing that was typed. */
  name: string;
  params: Readonly<Record<string, unknown>>;
  /** What the card shows. */
  target: string;
  /** What this call is. After an answer it has to be the same. */
  binding: unknown;
  declared: ToolClass[];
  domain?: string;
  escalation: readonly Escalation[];
  unnamed: boolean;
  urls: readonly string[];
  perform(run: Performing): Promise<ToolResult>;
  /** Comes before the action, while the session is with the person. Its text goes first. */
  wait?(ctx: ToolCtx, computerSessionId: string): Promise<string>;
  /** Asks another computer first and holds nothing meanwhile (L23 §5.11). */
  around?<T>(ctx: ToolCtx, work: () => Promise<T>): Promise<T>;
  /**
   * The element is not the one of the question. Gives the new view of the page (R4449). `said` is
   * what the error says about a part that was done.
   */
  changed?(run: Performing, said?: string): Promise<ToolResult>;
}

type PlanInput = Pick<Plan, 'kind' | 'class' | 'name' | 'target' | 'perform'> &
  Partial<Omit<Plan, 'kind' | 'class' | 'name' | 'target' | 'perform'>>;

export function planOf(input: PlanInput): Plan {
  const { params = {}, escalation = [] } = input;
  return {
    unnamed: false,
    urls: [],
    declared: riskOf(input.class, escalation),
    binding: params,
    ...input,
    params,
    escalation,
  };
}

/** The part of a plan that the session log takes. */
export const logged = ({
  class: actionClass,
  name,
  params,
}: Plan): Omit<ComputerAction<unknown>, 'run'> => ({ class: actionClass, name, params });

const MAX_RUNS = 500;

/**
 * The plan of the last call of each run. A tool of the browser runs alone in its run, so one is
 * enough. The second look after an answer finds the plan of the first one here, and compares.
 */
export function createPlans() {
  const byRun = new Map<string, { stepId: string; plan: Plan }>();
  return {
    of(runId: string, stepId: string): Plan | undefined {
      const kept = byRun.get(runId);
      return kept?.stepId === stepId ? kept.plan : undefined;
    },
    keep(runId: string, stepId: string, plan: Plan) {
      byRun.delete(runId);
      byRun.set(runId, { stepId, plan });
      // A run whose calls were all refused has no session, so nothing says that it ended.
      const [oldest] = byRun.keys();
      if (byRun.size > MAX_RUNS && oldest !== undefined) byRun.delete(oldest);
    },
    forget(runId: string) {
      byRun.delete(runId);
    },
  };
}
export type Plans = ReturnType<typeof createPlans>;

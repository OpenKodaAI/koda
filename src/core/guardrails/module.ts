import type { SecretRedactor } from '../secrets';
import type { CancelTimer } from '../kernel';
import type { ShellTarget } from './argv/types';
import { createFirstUseStore } from './audit/first-use';
import { createAuditStore } from './audit/store';
import { createEgressStore } from './egress/store';
import type { PolicyEnvironment, RunFactsSource, ToolClassesSource } from './ports';
import type { RunRules } from './rules/of-run';
import { createRuleStore } from './rules/store';
import { createGuardrailsService } from './service/guardrails';
import { matchEnvOf, type MachineFacts } from './service/policy-context';
import type { StoreContext } from './store/context';
import { createTaintStore } from './taint/store';

/**
 * Assembles package G of the guardrails module: the stores, the `Guardrails` service and the
 * daily audit prune (§5.17). Wired in `api/compose/guardrails.ts`.
 */

const DAY_MS = 86_400_000;
const DEFAULT_RETENTION_DAYS = 90;

export interface GuardrailsPolicyDeps extends StoreContext {
  machine: MachineFacts;
  hostMachine?(hostId: string): MachineFacts;
  redactor: SecretRedactor;
  env: PolicyEnvironment;
  runs: RunFactsSource;
  tools: ToolClassesSource;
  shellTarget: ShellTarget;
  runRules?: RunRules;
  /** `guardrails.auditRetentionDays` (7–3650; default 90). */
  auditRetentionDays(): number;
}

export function createGuardrailsPolicy(deps: GuardrailsPolicyDeps) {
  const rules = createRuleStore({
    ...deps,
    matchEnv: () => matchEnvOf(deps.machine),
    tools: {
      dynamicClasses: (name) =>
        name === 'shell' || (deps.tools.lookup(name)?.dynamicClasses ?? false),
    },
  });
  const taint = createTaintStore(deps);
  const egress = createEgressStore(deps);
  const audit = createAuditStore(deps.db);
  const firstUse = createFirstUseStore(deps.db);
  const guardrails = createGuardrailsService({
    machine: deps.machine,
    ...(deps.hostMachine ? { hostMachine: deps.hostMachine } : {}),
    redactor: deps.redactor,
    env: deps.env,
    rules,
    ...(deps.runRules ? { runRules: deps.runRules } : {}),
    taint,
    firstUse,
    runs: deps.runs,
    tools: deps.tools,
    audit,
    clock: deps.clock,
    shellTarget: deps.shellTarget,
  });

  let timer: CancelTimer | null = null;
  const prune = () => {
    timer = deps.clock.setTimer(DAY_MS, prune);
    const days = deps.auditRetentionDays();
    audit.prune(
      deps.clock.now(),
      Number.isInteger(days) && days >= 7 ? days : DEFAULT_RETENTION_DAYS,
    );
  };

  return {
    guardrails,
    rules,
    runRules: deps.runRules,
    taint,
    egress,
    audit,
    firstUse,
    start() {
      if (timer === null) prune();
    },
    stop() {
      timer?.();
      timer = null;
    },
  };
}

export type GuardrailsPolicy = ReturnType<typeof createGuardrailsPolicy>;

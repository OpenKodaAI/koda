import type {
  DecisionExplain,
  EffectiveMode,
  EnforcementView,
} from '@koda/contracts/entities/guardrails';
import { TOOL_CLASSES, type ToolClass } from '@koda/contracts/entities/tool';
import type { Id } from '@koda/contracts/ids';
import { PrincipalSchema } from '@koda/contracts/schemas/principal';
import type { SecretRedactor } from '../../secrets';
import type { WriteTx } from '../../db';
import { KodaError, type Clock } from '../../kernel';
import type { ShellTarget } from '../argv/types';
import type { AuditStore } from '../audit/store';
import { sandboxApplies } from '../decide/analyse';
import { baseOutcome } from '../decide/base-table';
import { minMode } from '../modes/effective';
import { readRuleFor } from '../decide/rule-match';
import { evaluate } from '../decide/steps';
import { isSensitiveFile } from '../paths/patterns';
import type {
  Decision,
  DecisionInput,
  Guardrails,
  RunFactsSource,
  RunPolicyFacts,
  ToolClassesSource,
} from '../ports';
import { protectRecord, integrationCall } from './integration';
import { deriveCallFacts } from './call-facts';
import { machineOf, modeOf, policyContextFor, type ContextDeps } from './policy-context';
import { approvalDetails, enforcementView, explainView, displayEvaluation } from './views';

/**
 * G's `Guardrails` (L09 §5.1–§5.3): the synchronous `decide` over the run's facts and G's stores,
 * the classes a run may see, `explain` (a dry run for a session) and the enforcement view. Every
 * missing fact fails closed: an unknown run is denied `not_exposed` in `plan`.
 */

export interface GuardrailsServiceDeps extends ContextDeps {
  redactor: SecretRedactor;
  runs: RunFactsSource;
  tools: ToolClassesSource;
  audit: AuditStore;
  clock: Clock;
  shellTarget: ShellTarget;
}

export interface GuardrailsService extends Guardrails {
  explain(
    sessionId: string,
    toolName: string,
    args: Readonly<Record<string, unknown>>,
  ): DecisionExplain;
  enforcement(agentId: string, hostId: string | undefined, sessionId?: string): EnforcementView;
  /** The sensitive files that no read rule of the run covers now (step 18). */
  leavesOut(runId: string): (path: string) => boolean;
  /** The `guardrail_decisions` row of an executed call, in its start transaction (AC 33). */
  recordDecision(
    tx: WriteTx,
    input: DecisionInput,
    decision: Decision,
    approvalId: string | null,
  ): number;
}

const agentIdOf = (id: string): Id<'agt'> | null =>
  id.startsWith('agt_') ? (id as Id<'agt'>) : null;

function frameDecision(e: ReturnType<typeof displayEvaluation>) {
  const sensitive = e.classes.some((c) => c !== 'read' && c !== 'network');
  if (e.decision === 'allow' && sensitive)
    return {
      ...e,
      decision: 'ask' as const,
      reasons: ['tainted_sensitive' as const],
      ruleId: null,
      alwaysOffered: false,
      proposedRule: null,
    };
  return { ...e, alwaysOffered: false, proposedRule: null };
}

function asRecorded(
  facts: RunPolicyFacts,
  { mode, unattended, external, tainted }: NonNullable<DecisionInput['recorded']>,
): RunPolicyFacts {
  return {
    ...facts,
    originModeCap: facts.originModeCap === null ? mode : minMode(facts.originModeCap, mode),
    unattended: facts.unattended || unattended,
    instructionSource: external ? 'external' : facts.instructionSource,
    ...(tainted ? { tainted } : {}),
  };
}

export function createGuardrailsService(deps: GuardrailsServiceDeps): GuardrailsService {
  function run(
    runFacts: RunPolicyFacts,
    input: {
      toolName: string;
      stepId?: string;
      classes: readonly ToolClass[];
      args: Readonly<Record<string, unknown>>;
      facts?: DecisionInput['facts'];
      mcpApp?: true;
      appServerId?: string;
    },
    dynamicClasses: boolean,
  ) {
    const facts = input.mcpApp
      ? {
          ...runFacts,
          instructionSource: 'external' as const,
          principal: `agent:${runFacts.agentId}` as const,
        }
      : runFacts;
    const tool = input.mcpApp
      ? deps.tools.lookup(input.toolName, facts, input.appServerId)
      : deps.tools.lookup(input.toolName, facts);
    const decision = tool?.integration?.(input.args, facts, input.stepId);
    const machine = machineOf(deps, facts.hostId);
    const { ctx } = policyContextFor(facts, deps, {
      grant: decision?.grant ?? null,
      scopeFacts: runFacts,
    });
    const classes = decision
      ? [...new Set([...input.classes, ...decision.classes])]
      : input.classes;
    const call = deriveCallFacts({
      toolName: input.toolName,
      classes,
      args: input.args,
      facts: input.facts,
      tool,
      cwd: ctx.scope.cwd,
      shellTarget: machine.flavour ?? deps.shellTarget,
      ...(machine.realpath ? { realpath: machine.realpath } : {}),
    });
    if (tool?.integration) integrationCall(call, decision ?? null, facts, ctx);
    else protectRecord(call, facts, input.args);
    const evaluation = evaluate(call, ctx, { agentId: agentIdOf(facts.agentId), dynamicClasses });
    return { ctx, call, facts, evaluation: displayEvaluation(call, evaluation, deps.redactor) };
  }

  const dynamic = (toolName: string) => deps.tools.lookup(toolName)?.dynamicClasses ?? true;

  return {
    decide(input) {
      const runFacts = deps.runs.forRun(input.runId);
      if (!runFacts) {
        return {
          decision: 'deny',
          reasonCodes: ['not_exposed'],
          effectiveMode: 'plan',
          taint: deps.taint.state(input.sessionId),
          ruleId: null,
          details: null,
          alwaysOffered: false,
          proposedRule: null,
        };
      }
      const current = {
        ...(input.recorded ? asRecorded(runFacts, input.recorded) : runFacts),
        ...(input.dispatchRecheck ? { recheckStepId: input.stepId } : {}),
      };
      const { ctx, call, evaluation, facts } = run(current, input, dynamic(input.toolName));
      const e = input.mcpApp ? frameDecision(evaluation) : evaluation;
      return {
        audit: {
          principal: facts.principal,
          unattended: facts.unattended,
          classes: e.classes,
          ...(e.reasons.includes('preauthorised_send') ? { recipient: call.recipient } : {}),
        },
        decision: e.decision,
        reasonCodes: e.reasons,
        effectiveMode: ctx.mode,
        taint: ctx.taint,
        ruleId: e.ruleId,
        details:
          e.decision === 'ask'
            ? approvalDetails(
                call,
                e,
                {
                  external: facts.instructionSource === 'external',
                  confined: sandboxApplies(call, ctx),
                },
                deps.redactor,
              )
            : null,
        alwaysOffered: e.alwaysOffered,
        proposedRule: e.proposedRule,
        ...(e.sessionOffered ? { sessionOffered: true } : {}),
      };
    },

    visibleClasses(runId) {
      const facts = deps.runs.forRun(runId);
      if (!facts) return [];
      const { mode } = modeOf(facts, deps);
      const inside = { readInside: true, writeInside: true };
      return TOOL_CLASSES.filter((cls) => {
        if (
          (cls === 'send' || cls === 'spend' || cls === 'delete' || cls === 'publish') &&
          !facts.flags[cls]
        ) {
          return false;
        }
        return baseOutcome([cls], inside, mode) !== 'deny';
      });
    },

    leavesOut(runId) {
      const facts = deps.runs.forRun(runId);
      if (!facts) return isSensitiveFile;
      const { ctx } = policyContextFor(facts, deps);
      return (path) => isSensitiveFile(path) && !readRuleFor(path, ctx);
    },

    effectiveMode(runId): EffectiveMode {
      const facts = deps.runs.forRun(runId);
      return facts ? modeOf(facts, deps).mode : 'plan';
    },

    explain(sessionId, toolName, args) {
      const facts = deps.runs.forSession(sessionId);
      if (!facts) throw new KodaError('session.not_found');
      const tool = deps.tools.lookup(toolName);
      if (!tool) throw new KodaError('tool.not_found');
      return explainView(
        run(facts, { toolName, classes: tool.classes, args }, tool.dynamicClasses).evaluation,
      );
    },

    enforcement(agentId, hostId, sessionId) {
      const runtime = deps.runs.agentRuntime(agentId);
      if (runtime === undefined)
        throw new KodaError(sessionId ? 'runtime.blocked_by_policy' : 'agent.not_found');
      const view =
        deps.env.runtimeEnforcement?.(agentId, hostId, sessionId) ??
        enforcementView(agentId as Id<'agt'>, runtime, hostId ?? 'local');
      const facts = sessionId ? deps.runs.forSession(sessionId, agentId) : null;
      if (!facts) return view;
      // A CLI says itself how far it goes with its login, its version and what was accepted of it.
      const runtimeMax = view.mode?.effective ?? facts.runtimeMax ?? 'full-access';
      // The last run may have been of another runtime, or there was none yet.
      const { runtime: now } = view;
      const { mode: effective, caps } = modeOf({ ...facts, runtime: now, runtimeMax }, deps);
      return { ...view, mode: { chosen: facts.conversationMode, effective, caps } };
    },

    recordDecision(tx, input, decision, approvalId) {
      const audit = decision.audit;
      const principal = PrincipalSchema.safeParse(audit?.principal);
      if (!audit || !principal.success)
        throw new KodaError('core.internal', { detail: 'missing audit context' });
      const at = deps.clock.now();
      if (decision.ruleId) deps.rules.recordMatch(tx, decision.ruleId, at);
      if (decision.decision === 'allow' && decision.reasonCodes.includes('preauthorised_send')) {
        const { agentId, toolName } = input;
        deps.firstUse.recordFirstUse(tx, { agentId, toolName, classes: ['send'], approvalId, at });
        if (audit.recipient) deps.firstUse.recordRecipient(tx, agentId, audit.recipient, at);
      }
      return deps.audit.record(
        tx,
        {
          runId: input.runId,
          stepId: input.stepId,
          agentId: input.agentId,
          principal: principal.data,
          toolName: input.toolName,
          classes: audit.classes,
          effectiveMode: decision.effectiveMode,
          taint: decision.taint,
          unattended: audit.unattended,
          decision: decision.decision,
          reasons: decision.reasonCodes,
          ruleId: decision.ruleId,
          approvalId,
          argsDigest: input.argsDigest,
        },
        at,
      );
    },
  };
}

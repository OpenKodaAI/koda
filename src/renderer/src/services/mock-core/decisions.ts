import type {
  DecisionExplain,
  GuardrailRule,
  RuleFields,
  RuleMatcher,
} from '@koda/contracts/entities/guardrails';
import type { RunView, StepView } from '@koda/contracts/entities/session';
import type { ToolClass } from '@koda/contracts/entities/tool';
import type { Principal } from '@koda/contracts/principal';
import { MOCK_SETTINGS_ENV } from './settings-defaults';
import type { MockState } from './state';
import { ASKING_TOOLS } from './simulator/scripts';

interface Request {
  agentId: string;
  name: string;
  args: Record<string, unknown>;
}

function matches(matcher: RuleMatcher, call: Request): boolean {
  const { args, name } = call;
  switch (matcher.kind) {
    case 'host': {
      if (typeof args.url !== 'string') return false;
      try {
        const { hostname } = new URL(args.url);
        return matcher.host.startsWith('*.')
          ? hostname.endsWith(matcher.host.slice(1))
          : hostname === matcher.host;
      } catch {
        return false;
      }
    }
    case 'literal_path':
    case 'path': {
      const access = name === 'read_file' ? 'read' : name === 'delete_path' ? 'delete' : 'write';
      if (access !== matcher.access || typeof args.path !== 'string') return false;
      if (matcher.kind === 'literal_path') {
        const base = matcher.path
          .replace(/^~(?=\/|$)/, String(MOCK_SETTINGS_ENV.homeDir))
          .replace(/\/+$/, '');
        return (
          args.path === base || (matcher.scope === 'directory' && args.path.startsWith(base + '/'))
        );
      }
      return matcher.glob.endsWith('/**')
        ? args.path.startsWith(matcher.glob.slice(0, -2))
        : args.path === matcher.glob;
    }
    case 'recipient':
      return (
        matcher.target === args.to &&
        matcher.accountId === args.accountId &&
        matcher.integrationId === args.integrationId
      );
    case 'command': {
      if (name !== 'shell' || typeof args.command !== 'string') return false;
      const command = [matcher.program, ...matcher.args].join(' ');
      return (
        command === args.command ||
        (matcher.rest === 'any' && args.command.startsWith(command + ' '))
      );
    }
    case 'tool':
      return true;
  }
}

function selected(rule: GuardrailRule, call: Request) {
  if (rule.status !== 'active' || !rule.enabled || (rule.agentId && rule.agentId !== call.agentId))
    return false;
  if (rule.toolName && rule.toolName !== call.name) return false;
  return matches(rule.matcher, call);
}

/** No command or network access takes place. The web demo replays only scripted effects. */
export function explain(state: MockState, call: Request, killed: boolean): DecisionExplain {
  if (state.tools.definitions.get(call.name)?.enabled === false)
    return { decision: 'deny', reasons: ['not_exposed'], alwaysOffered: false };
  if (killed) return { decision: 'deny', reasons: ['killed'], alwaysOffered: false };
  const rows = [...state.policy.rules.values()].filter((row) => selected(row, call));
  const rule = rows.find((row) => row.effect === 'ask') ?? rows[0];
  if (rule)
    return {
      decision: rule.effect,
      reasons: [`rule_${rule.effect}`],
      ruleId: rule.id,
      alwaysOffered: false,
    };
  if (ASKING_TOOLS.has(call.name)) {
    const path = call.args.path;
    const forAgent = { agentId: call.agentId as `agt_${string}`, effect: 'allow' as const };
    const proposedRule: RuleFields =
      call.name === 'write_file' && typeof path === 'string'
        ? { ...forAgent, matcher: { kind: 'path', glob: path, access: 'write' } }
        : { ...forAgent, matcher: { kind: 'tool' }, toolName: call.name };
    return {
      decision: 'ask',
      reasons: ['mode_ask'],
      alwaysOffered: true,
      proposedRule,
    };
  }
  return { decision: 'allow', reasons: [], alwaysOffered: false };
}

export function recordDecision(
  state: MockState,
  run: RunView,
  step: StepView,
  call: Pick<Request, 'name' | 'args'> & { principal?: Principal },
  decision: DecisionExplain,
  approvalId: `apr_${string}` | null,
  classes: ToolClass[],
) {
  const toolName = call.name;
  const { audit, rules } = state.policy;
  const at = state.kernel.iso();
  const matched = decision.ruleId ? rules.get(decision.ruleId) : undefined;
  if (matched) {
    rules.set(matched.id, { ...matched, lastMatchedAt: at, matchCount: matched.matchCount + 1 });
  }
  audit.unshift({
    id: audit.length + 1,
    at,
    runId: run.id,
    stepId: step.id,
    agentId: run.agentId,
    principal: call.principal ?? 'local-desktop',
    toolName,
    classes,
    effectiveMode: run.permissionMode,
    taintState: run.sessionTaint ?? 'clean',
    unattended: run.unattended,
    decision: decision.decision,
    reasonCodes: decision.reasons,
    ruleId: decision.ruleId ?? null,
    approvalId,
  });
  const latest = audit[0];
  if (latest) state.tools.requested(latest, run.sessionId, call.args);
  state.kernel.change('guardrails', step.id);
}

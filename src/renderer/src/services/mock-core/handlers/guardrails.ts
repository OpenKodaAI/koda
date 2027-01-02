import type { GuardrailLimits, GuardrailsState } from '@koda/contracts/entities/guardrails';
import type { EnforcementRowKey } from '@koda/contracts/entities/runtime';
import { enforcement, nativeMode } from '../runtimes/policy';
import { explain } from '../decisions';
import { fail, optionalKey, record, result, str } from '../kernel';
import { paginate } from './lists';
import type { MockContext, MockHandlers } from './types';

const NATIVE: EnforcementRowKey[] = [
  'approval',
  'scope',
  'denylist',
  'koda_sandbox',
  'egress',
  'taint',
  'loops',
  'budgets',
  'redaction',
  'env',
  'mcp',
  'kill',
];

function state(ctx: MockContext): GuardrailsState {
  const engaged = ctx.sim.runs.killSwitch;
  const { sandbox, limits } = ctx.state.policy;
  return {
    killSwitch: {
      engaged,
      engagedAt: ctx.sim.runs.killSwitchAt,
      engagedBy: engaged ? 'local-desktop' : null,
    },
    sandbox: [...sandbox].map(([target, row]) => ({
      target,
      status: 'not_applicable',
      reasonKey: null,
      ...row,
    })),
    limits: { ...limits },
    integrity: { reviewPending: false, resets: [], anchorUnconfirmed: null },
  };
}

function changed(ctx: MockContext): number {
  ctx.kernel.change('guardrails', null);
  return ctx.kernel.change('status', null);
}

function sandbox(input: Record<string, unknown>, ctx: MockContext) {
  const target = typeof input.hostId === 'string' ? input.hostId : 'local';
  const settings = ctx.state.policy.sandbox;
  const allowUnsandboxed = input.value === true;
  const acknowledged = input.acknowledge === true || settings.get(target)?.acknowledged === true;
  if (allowUnsandboxed && !acknowledged) fail('guardrail.unsandboxed_ack_required');
  if (allowUnsandboxed && ctx.state.vault.state !== 'unlocked') fail('vault.locked');
  settings.set(target, { allowUnsandboxed, acknowledged });
  return result(state(ctx), changed(ctx));
}

function setLimits(input: Record<string, unknown>, ctx: MockContext) {
  const { limits } = ctx.state.policy;
  const patch: Partial<GuardrailLimits> = {};
  for (const field of Object.keys(limits) as (keyof GuardrailLimits)[]) {
    const value = input[field];
    if (typeof value !== 'number') continue;
    if (ctx.state.vault.state !== 'unlocked' && value > limits[field]) fail('vault.locked');
    patch[field] = value;
  }
  Object.assign(limits, patch);
  return result({ ...limits }, changed(ctx));
}

export const guardrailHandlers: MockHandlers = {
  'guardrails.state': (_input, ctx) => state(ctx),
  'guardrails.setLimits': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'guardrails.setLimits', () => setLimits(input, ctx)),
  'guardrails.setAllowUnsandboxed': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'guardrails.setAllowUnsandboxed', () =>
      sandbox(input, ctx),
    ),
  'guardrails.reviewIntegrity': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'guardrails.reviewIntegrity', () =>
      result(state(ctx), ctx.kernel.head),
    ),
  'guardrails.clearFileTaint': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'guardrails.clearFileTaint', () => {
      ctx.state.knowledge.marks.delete(str(input, 'path'));
      ctx.state.audit('taint.cleared', 'file', null);
      return result({ ok: true }, ctx.kernel.change('guardrails', null));
    }),
  'guardrails.enforcement': (input, ctx) => {
    const target = {
      agentId: str(input, 'agentId'),
      ...(typeof input.hostId === 'string' ? { hostId: input.hostId } : {}),
      ...(typeof input.sessionId === 'string' ? { sessionId: input.sessionId } : {}),
    };
    return (
      enforcement(ctx, target) ?? {
        agentId: ctx.state.agent(target.agentId).id,
        runtime: 'native',
        target: target.hostId ?? 'local',
        rows: NATIVE.map((guardrail) => ({ guardrail, level: 'M', noteKey: null })),
        guarantee: 'full',
        fullAccess: { ackRequired: false, unenforced: [] },
        external: { ackRequired: false, unenforced: [] },
        ...nativeMode(ctx, target),
      }
    );
  },
  'guardrails.audit': (input, ctx) => {
    const rows = ctx.state.policy.audit
      .filter((row) => input.runId === undefined || input.runId === row.runId)
      .filter((row) => input.agentId === undefined || input.agentId === row.agentId)
      .filter((row) => typeof input.from !== 'string' || row.at >= input.from)
      .filter((row) => typeof input.to !== 'string' || row.at <= input.to);
    return paginate(rows, input, 100, 500);
  },
  'guardrails.explain': (input, ctx) => {
    const log = ctx.sim.sessions.all().find((item) => item.sessionId === input.sessionId);
    if (!log) fail('session.not_found');
    const tool = ctx.state.tools.definition(str(input, 'toolName'));
    const agentId = ctx.state.conversation(log.conversationId).agentIds[0] ?? '';
    return explain(
      ctx.state,
      { agentId, name: tool.name, args: record(input.args) },
      ctx.sim.runs.killSwitch,
    );
  },
  'guardrails.engageKillSwitch': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'guardrails.engageKillSwitch', () => {
      if (!ctx.sim.runs.killSwitch) ctx.sim.runs.engageKillSwitch();
      return result(state(ctx), changed(ctx));
    }),
  'guardrails.releaseKillSwitch': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'guardrails.releaseKillSwitch', () => {
      if (ctx.state.vault.state !== 'unlocked') fail('vault.locked');
      ctx.sim.runs.releaseKillSwitch();
      // A person who releases it here releases the hosts that have their own on (L24b §5.26).
      for (const host of ctx.state.hosts.rows.values()) {
        if (!host.killSwitchOn) continue;
        delete host.killSwitchOn;
        ctx.state.hosts.changed(host.id);
      }
      return result(state(ctx), changed(ctx));
    }),
};

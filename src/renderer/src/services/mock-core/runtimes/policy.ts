import type { EnforcementView } from '@koda/contracts/entities/guardrails';
import type {
  EnforcementLevel,
  EnforcementRow,
  EnforcementRowKey,
} from '@koda/contracts/entities/runtime';
import type { FullAccessRow } from '@koda/contracts/entities/runtime-access';
import type { PermissionMode } from '@koda/contracts/entities/common';
import type { Conversation } from '@koda/contracts/entities/conversation';
import { agentCli } from '@koda/contracts/providers/brands';
import type { MockState } from '../state';
import type { MockCredential } from '../providers-state';
import type { MockContext } from '../handlers/types';
import { selectedCredential } from '../simulator/credential-holds';
import { fail, result } from '../kernel';
import { ok, type Handlers } from '../code/shared';
import { HERE, program, reached, supportsCompact } from './state';
import { login } from './credentials';

const MODES = ['ask', 'auto-edit', 'plan', 'full-access'] as const;
const rank = { M: 0, O: 0, A: 1, N: 2 };
const own = new Set(['approval', 'cli_sandbox', 'egress', 'taint', 'mcp']);
const external = new Set(['approval', 'scope', 'denylist']);
const after = new Set([...external, 'egress', 'taint']);
const passive = new Set(['redaction', 'loops', 'kill', 'budgets']);
type Login = NonNullable<MockCredential['login']>;
function levels(identity: Login, mode: PermissionMode): EnforcementRow[] {
  const rt = agentCli(identity.kind).runtime;
  const codex = rt === 'codex',
    acp = rt === 'acp';
  const approval = acp ? 'N' : !codex || mode === 'ask' ? 'M' : mode === 'plan' ? 'O' : 'N';
  const rows: Record<EnforcementRowKey, EnforcementLevel> = {
    approval,
    scope: 'N',
    denylist: 'N',
    cli_sandbox: codex || rt === 'claude-cli' ? 'O' : 'N',
    koda_sandbox: 'N',
    egress: codex ? 'O' : 'N',
    taint: acp ? 'N' : codex ? 'A' : 'M',
    loops: 'A',
    budgets: acp ? 'N' : 'A',
    redaction: 'N',
    env: 'M',
    mcp: 'N',
    kill: 'A',
  };
  return (Object.keys(rows) as EnforcementRowKey[]).map((guardrail) => {
    const overridden = !identity.isolated && own.has(guardrail);
    const level = overridden ? 'N' : rows[guardrail];
    return {
      guardrail,
      level,
      noteKey: overridden ? 'own_config' : 'runtime.guarantee.' + guardrail + '.' + level,
    };
  });
}
function acceptedBy(wanted: FullAccessRow, accepted: FullAccessRow[]) {
  return accepted.some((a) => a.key === wanted.key && rank[a.letter] >= rank[wanted.letter]);
}
const grantKey = (hostId: string | undefined, kind: string) => `${hostId ?? HERE}/${kind}`;
function access(state: MockState, identity: Login) {
  const unenforced = levels(identity, 'full-access').filter(
    (r) =>
      (r.level === 'N' && !passive.has(r.guardrail)) || (r.level === 'A' && after.has(r.guardrail)),
  );
  const wanted = unenforced.map(({ guardrail: key, level: letter }) => ({ key, letter }));
  const accepted =
    state.vault.state === 'unlocked'
      ? (state.runtimes.coverage.get(grantKey(identity.hostId, agentCli(identity.kind).runtime)) ??
        [])
      : [];
  const uncovered = wanted.filter((r) => !acceptedBy(r, accepted));
  return { ackVersion: 1, ackRequired: !!uncovered.length, uncovered, unenforced };
}
function selected(
  state: MockState,
  agentId: string,
  conversation?: Conversation,
  hostId: string = HERE,
) {
  const agent = state.agent(agentId);
  const model = conversation?.modelId ?? agent.modelId;
  const provider = conversation?.providerConnectionId ?? model?.split(':')[0] ?? agent.providerId;
  const own = provider ? selectedCredential(state, agent.id, provider) : undefined;
  if (!own?.login || hostId === HERE) return own;
  const { kind } = own.login;
  // A login never leaves its computer, so a host needs one of its own (L05 §5.1).
  return (
    state.providers
      .credentialsOf(own.connectionId)
      .find(
        ({ login, status }) => login?.kind === kind && login.hostId === hostId && status === 'ok',
      ) ?? fail('runtime.host_login_missing')
  );
}
type Target = { agentId?: string; hostId?: string; sessionId?: string };
function resolve(ctx: MockContext, target: Target) {
  const log = target.sessionId
    ? ctx.sim.sessions.all().find((row) => row.sessionId === target.sessionId)
    : undefined;
  const conversation = log ? ctx.state.conversations.get(log.conversationId) : undefined;
  if (target.sessionId && !conversation) fail('runtime.blocked_by_policy');
  const id = target.agentId ?? conversation?.leadAgentId ?? fail('runtime.blocked_by_policy');
  if (conversation) {
    const participant =
      conversation.kind === 'channel'
        ? conversation.agentIds.some((candidate) => candidate === id)
        : conversation.leadAgentId === id;
    if (!participant || !ctx.state.agents.some((a) => a.id === id && a.state !== 'archived'))
      fail('runtime.blocked_by_policy');
  }
  const agent = ctx.state.agent(id);
  const credential = selected(ctx.state, id, conversation, target.hostId);
  if (credential?.login) reached(ctx, target.hostId);
  const mode = conversation?.permissionMode ?? agent.permissions.mode;
  return { agent, credential, mode };
}
export function enforcement(ctx: MockContext, target: Target): EnforcementView | undefined {
  const { agent, credential, mode } = resolve(ctx, target);
  const identity = credential?.login;
  if (!identity) return;
  const rt = agentCli(identity.kind).runtime;
  const unenforced = levels(identity, 'ask').filter(
    (row) => external.has(row.guardrail) && rank[row.level] > 0,
  );
  return {
    agentId: agent.id,
    runtime: rt,
    target: identity.hostId ?? 'local',
    rows: levels(identity, mode),
    guarantee: rt === 'acp' ? 'minimal' : 'partial',
    fullAccess: access(ctx.state, identity),
    external: { ackRequired: !!unenforced.length, unenforced },
    ...modeOf(target, mode, access(ctx.state, identity).ackRequired),
  };
}
/** The mode of the chat of a session. A CLI whose limits nobody accepted has no full access. */
function modeOf(target: Target, chosen: PermissionMode, unaccepted: boolean) {
  if (!target.sessionId) return {};
  const lowered = unaccepted && chosen === 'full-access';
  return {
    mode: lowered
      ? { chosen, effective: 'auto-edit' as const, caps: ['runtime' as const] }
      : { chosen, effective: chosen, caps: [] },
  };
}
export function nativeMode(ctx: MockContext, target: Target) {
  return modeOf(target, resolve(ctx, target).mode, false);
}
export function dispatch(
  state: MockState,
  id: string,
  conversation: Conversation,
  mode: PermissionMode,
  tainted = false,
) {
  const credential = selected(state, id, conversation, conversation.hostId);
  const identity = credential?.login;
  if (!identity) return { runtime: 'native', permissionMode: mode, notEnforced: [] };
  const { flag } = agentCli(identity.kind);
  if (!state.runtimes.accepted.has(flag) || state.setting(flag) !== true)
    fail('runtime.disclosure_required');
  if (credential.status === 'signed-out') fail('provider.cli_signed_out');
  const caps = access(state, identity);
  const permissionMode =
    mode === 'full-access' && (caps.ackRequired || tainted) ? 'auto-edit' : mode;
  const notEnforced =
    permissionMode === 'full-access' ? caps.unenforced.map((row) => row.guardrail) : [];
  return { runtime: agentCli(identity.kind).runtime, permissionMode, notEnforced };
}
/** Koda can be asked from there: over the link, or by the Koda of the host (L05 §5.14.2). */
function answers({ state }: MockContext, hostId: string = HERE) {
  if (hostId === HERE) return true;
  const { mode, capabilities: caps } = state.hosts.get(hostId);
  if (mode === 'remote-core') return true;
  const helper = caps?.windows ? caps.windows.cliHelper : caps?.posix?.supervisor === 'hook';
  return helper && !!caps && (caps.forwards.remoteTcp || caps.forwards.streamLocal);
}

export const policyHandlers = {
  'runtimes.capabilities': (i, ctx) => {
    const id =
      'credentialId' in i
        ? i.credentialId
        : (resolve(ctx, i).credential?.id ?? fail('provider.not_found'));
    const { credential, ...identity } = login(ctx, id);
    const { kind } = identity;
    const rt = agentCli(kind).runtime;
    const { oneShot, modes } = program(kind);
    const { ackRequired, unenforced } = access(ctx.state, identity);
    const models =
      credential.status === 'ok'
        ? ctx.state.providers
            .modelsOf(credential.connectionId)
            .filter((m) => m.available)
            .map((m) => m.profile.slug)
            .slice(0, 500)
        : [];
    return {
      steer: rt === 'codex' ? 'native' : 'queue',
      compact: supportsCompact(rt),
      resume: rt !== 'acp',
      oneShot,
      models,
      permissionModes:
        rt === 'claude-cli' && !answers(ctx, identity.hostId)
          ? ['plan', 'full-access']
          : MODES.filter((mode) => !modes || modes.includes(mode)),
      fullAccess: { ackRequired, unenforced },
    };
  },
  'runtimes.acknowledgeFullAccess': ({ target, rows, ackVersion }, ctx) => {
    if (ctx.state.vault.state !== 'unlocked') fail('vault.locked');
    const view = enforcement(ctx, target) ?? fail('runtime.ack_stale');
    const { fullAccess: required } = view;
    const stale = rows.some(
      (r) => !required.unenforced.some((w) => w.guardrail === r.key && w.level === r.letter),
    );
    const missing = required.uncovered?.some((r) => !acceptedBy(r, rows));
    if (ackVersion !== required.ackVersion || missing || stale) fail('runtime.ack_stale');
    const grants = ctx.state.runtimes.coverage;
    const key = grantKey(view.target === 'local' ? HERE : view.target, view.runtime);
    const accepted = grants.get(key) ?? [];
    grants.set(key, [...accepted, ...rows.filter((r) => !acceptedBy(r, accepted))]);
    return result(
      { ackId: ctx.kernel.newId('fac') },
      ctx.kernel.change('guardrails', null, 'invalidate'),
    );
  },
  'runtimes.revokeFullAccess': ({ hostId, runtime }, ctx) => {
    ctx.state.runtimes.coverage.delete(grantKey(reached(ctx, hostId), runtime));
    if (hostId === undefined || hostId === HERE) ctx.sim.runs.capRuntime(runtime);
    return result(ok, ctx.kernel.change('guardrails', null, 'invalidate'));
  },
} satisfies Handlers;

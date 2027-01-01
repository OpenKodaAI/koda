import { isDeepStrictEqual } from 'node:util';
import * as z from 'zod';
import { SECURE_FORM_TTL_MS } from '@koda/contracts/entities/vault';
import { nativeRequestTimeoutMs } from '../../integrations';
import type { ToolClass } from '@koda/contracts/entities/tool';
import type { ProjectGitTools } from '../../code';
import type { ForgeDeps } from '../../forge';
import type { NativeContext } from '../../integrations';
import { KodaError } from '../../kernel';
import type { Secrets } from '../../secrets';
import type { Storage } from '../../storage';
import { canonicalJson, normaliseToolName, toolDigest, type ToolCallRequest } from '../../tools';
import type { M3Area } from './m3';
import type { McpSignInDeps } from './m5-sign-in';
import type { Kernel } from './types';

export interface AccessDeps {
  m3: M3Area;
  storage: Storage;
  secrets: Secrets;
  active(): Pick<McpSignInDeps, 'runner' | 'engineRuns'>;
  git(): {
    gitTools: ProjectGitTools;
    resolve: ForgeDeps['resolve'];
    allowHost(input: { runId: string; agentId: string; host: string; port: number }): boolean;
  };
}
export interface Invocation {
  call: ToolCallRequest;
  tool: string;
  args: Record<string, unknown>;
  accountId: string;
  integrationId: string;
  classes: readonly ToolClass[];
  guard(): void;
  signal: AbortSignal;
}
export function denied(): never {
  throw new KodaError('guardrail.denied');
}
interface Owner {
  state: string;
  pause: number;
  conversationId: string;
  worktreeId: string | null;
  method: number;
  base: string | null;
  region: string | null;
  expires: number | null;
  approved: number;
  access: string;
}

// Transport credentials are resolved after selection. Compare durable identities,
// including their references, without retaining the resolved credentials here.
export function ownership(k: Kernel) {
  return k.db.conn.prepare<
    {
      runId: string;
      sessionId: string;
      stepId: string;
      agentId: string;
      accountId: string;
      integrationId: string;
      toolName: string;
      digest: string;
      classes: string;
    },
    Owner
  >(`select r.status state,r.pause_requested pause,c.id conversationId,c.worktree_id worktreeId,
  a.external_id,a.connected_at,a.base_url base,a.auth_method,a.grant_id,a.client_id,
  a.secret_ref,a.api_secret_ref,a.granted_scopes,a.api_scopes,a.region,case when a.expires_at is null then o.expires_at
      when o.expires_at is null then a.expires_at
      else min(a.expires_at,o.expires_at) end expires,
  d.method_index method,d.fields_json,g.access,g.ask_first,g.updated_at,g.mac,
  t.approval_id,t.decision,t.decision_reason,t.started_at,p.id is not null approved,
  p.kind,p.answer,p.answered_at,p.answered_by
  from tool_calls t
  join runs r on r.id=t.run_id and r.agent_id=t.agent_id and r.session_id=t.session_id
  join steps s on s.id=t.step_id and s.run_id=t.run_id and s.session_id=t.session_id
  join sessions u on u.id=r.session_id and u.conversation_id=r.conversation_id
  join conversations c on c.id=r.conversation_id and c.active_session_id=u.id
  join agents ag on ag.id=r.agent_id and ag.state='active'
  join integration_accounts a on a.id=t.integration_account_id and a.status='connected'
  join integration_connection_details d on d.account_id=a.id
  join integration_account_agents l on l.account_id=a.id and l.agent_id=r.agent_id
  join integration_grants g on g.integration_id=a.integration_id and g.agent_id=l.agent_id and g.access<>'off'
  left join mcp_oauth_grants o on o.id=a.grant_id and o.integration_account_id=a.id and o.client_id=a.client_id
  left join approvals p on p.id=t.approval_id and p.run_id=r.id and p.step_id=t.step_id
    and p.session_id=u.id and p.agent_id=r.agent_id and p.state='answered'
    and p.conversation_id=c.id and p.host_id is null
    and ((p.tool_name=t.tool_name and p.classes=t.classes and p.answer in ('allow-once','always-allow'))
      or (p.kind='outcome_unknown' and p.answer='run_again' and t.resolution='run_again'))
  where t.step_id=@stepId and t.run_id=@runId and t.session_id=@sessionId and t.agent_id=@agentId
    and t.tool_name=@toolName and t.args_digest=@digest and t.classes=@classes
    and t.executor='koda' and t.host_id is null and t.status='running'
    and t.view_kind='tool' and t.decision in ('allow','ask')
    and (t.decision='allow' or p.id is not null)
    and r.runtime='native' and r.host_id is null and u.status='active'
    and c.status='active' and c.deleted_at is null and s.kind='tool' and s.status='running'
    and exists (select 1 from messages m where m.id=s.message_id and m.run_id=t.run_id
      and m.session_id=u.id and m.conversation_id=c.id and m.author_agent_id=t.agent_id
      and m.branch='current' and m.status='streaming')
    and ((a.grant_id is null and a.auth_method!='oauth-mcp') or o.status='valid')
    and a.id=@accountId and a.integration_id=@integrationId`);
}

type Phase = 'running' | 'waiting_input' | 'watch';

function requireLive(row: Owner, phase: Phase, integration: string, now: number) {
  if (row.expires !== null && row.expires <= now)
    throw new KodaError('integrations.account_expired');
  if (phase === 'watch' && integration === 'vercel') {
    if (!['waiting_input', 'paused', 'running'].includes(row.state)) return denied();
    return;
  }
  if (row.pause || row.state !== (phase === 'watch' ? 'running' : phase)) return denied();
}

function requireRisk(integration: string, classes: readonly ToolClass[]) {
  if (!classes.includes('network')) return denied();
  if (integration === 'gitlab' && !classes.includes('publish')) return denied();
  if (
    (integration === 'vercel' || integration === 'gitlab') &&
    (!classes.includes('write') || !classes.includes('send'))
  )
    return denied();
}

export function authorizeInvocation(
  k: Kernel,
  d: AccessDeps,
  input: Invocation,
  owners: ReturnType<typeof ownership>,
) {
  const { call, integrationId, accountId, tool, signal } = input;
  const classes = [...input.classes];
  const { runId, stepId, sessionId, agentId, toolName } = call;
  if (call.app || toolName !== normaliseToolName(integrationId + '__' + tool)) return denied();
  const args = structuredClone(input.args);
  requireRisk(integrationId, classes);
  const parsed = z.record(z.string(), z.unknown()).safeParse(structuredClone(call.args));
  if (!parsed.success) return denied();
  const raw = parsed.data;
  const { koda_account: selected, ...routed } = raw;
  if ((selected !== undefined && selected !== accountId) || !isDeepStrictEqual(args, routed))
    return denied();
  const digest = toolDigest(canonicalJson(raw));
  const keys = {
    runId,
    stepId,
    sessionId,
    agentId,
    toolName,
    digest,
    integrationId,
    accountId,
    classes: JSON.stringify(classes),
  };
  const policy = d.m3.guardrails.policy;
  const revoked = new AbortController();
  function recheckPolicy(row: Owner) {
    const next = policy.guardrails.decide({
      runId,
      stepId,
      sessionId,
      agentId,
      toolName,
      classes: [...classes],
      argsDigest: digest,
      args: raw,
      facts: { paths: [] },
      dispatchRecheck: true,
    });
    if (next.decision === 'deny' || (next.decision === 'ask' && !row.approved && !call.retry))
      return denied();
    if (integrationId === 'vercel' && next.taint === 'tainted')
      throw new KodaError('secret.request_tainted');
  }
  function current(phase: Phase) {
    signal.throwIfAborted();
    input.guard();
    if (d.m3.safety.killSwitch.isEngaged()) return denied();
    const row = owners.get(keys);
    if (!row) return denied();
    if (classes.includes('write') && row.access !== 'write') return denied();
    requireLive(row, phase, integrationId, k.clock.now());
    recheckPolicy(row);
    const { state: _state, pause: _pause, ...owner } = row;
    return owner;
  }
  const owner = current('running');
  let claimed = false;
  let disposed = false;
  let used = false;
  let active = signal;
  function check(phase: Phase = 'running') {
    active.throwIfAborted();
    if (disposed || !claimed || !isDeepStrictEqual(owner, current(phase))) return denied();
  }
  function attach(ctx: NativeContext) {
    if (
      used ||
      accountId !== ctx.accountId ||
      integrationId !== ctx.integrationId ||
      owner.method !== ctx.methodIndex ||
      owner.region !== (ctx.region ?? null) ||
      owner.base !== (ctx.configuredOrigin ?? null)
    )
      return denied();
    used = true;
    active = AbortSignal.any([signal, revoked.signal, ...(ctx.signal ? [ctx.signal] : [])]);
    let off: () => void = () => undefined;
    let stop: () => void = () => undefined;
    function monitor() {
      k.db.whenIdle(() => {
        if (disposed || active.aborted) return;
        try {
          check('watch');
        } catch {
          revoked.abort();
        }
      });
    }
    function claim(name: string, actual: unknown) {
      if (claimed || name !== tool || !isDeepStrictEqual(args, actual)) return denied();
      active.throwIfAborted();
      claimed = true;
      check();
      off = k.bus.on('feed.appended', monitor);
      const remaining = owner.expires === null ? Infinity : owner.expires - k.clock.now();
      if (remaining <= SECURE_FORM_TTL_MS + nativeRequestTimeoutMs) {
        stop = k.clock.setTimer(Math.max(0, remaining), () => revoked.abort());
      }
    }
    function dispose() {
      disposed = true;
      off();
      stop();
    }
    return { ...ctx, signal: active, claim, dispose, guard: () => check() };
  }
  return { owner, args, check, attach };
}
export type Authority = ReturnType<typeof authorizeInvocation>;

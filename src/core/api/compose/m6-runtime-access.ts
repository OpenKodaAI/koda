import { PermissionModeSchema, type PermissionMode } from '@koda/contracts/entities/common';
import type { RuntimeKind } from '@koda/contracts/entities/runtime';
import type { Db } from '../../db';
import type { CliChoice, CliRequest, CliTarget } from '../../engine';
import { enforcementView, minMode } from '../../guardrails';
import type { Id } from '@koda/contracts/ids';
import { KodaError } from '../../kernel';
import type { ModelPolicyModule } from '../../model-policy';
import type { Providers } from '../../providers';
import type {
  InstallFacts,
  PolicyFacts,
  PolicyTarget,
  createRuntimeInstalls,
  createRuntimePolicy,
} from '../../runtimes';
import { routeCredential } from './runner-routing';
import { runtimeParticipant } from './m6-runtime-member';
import type { CoveredSigning } from './covered';

type Login = Pick<ReturnType<typeof createRuntimeInstalls>, 'facts'>;
type Policy = Pick<ReturnType<typeof createRuntimePolicy>, 'dispatch' | 'capabilities'>;
interface Access {
  db: Db;
  providers: Pick<Providers, 'directory' | 'selection'>;
  policy: Pick<ModelPolicyModule, 'pin'>;
  signing: Pick<CoveredSigning, 'effective'>;
  installations(): Login;
  enforcement(): Policy;
  /** On a host: the highest mode of a login, which its desktop decided (L05 §5.14.3). */
  capOf?(agentId: string, credentialId: string): PermissionMode;
  skillsSynced(
    input: Pick<CliRequest, 'agentId' | 'sessionId' | 'external'> &
      Pick<CliTarget, 'runtime' | 'hostId'>,
  ): boolean;
}
interface Scope {
  agentId: string;
  conversationId: string | null;
  sessionId: string | null;
  modelId: string | null;
  hostId: string | null;
  override: string | null;
}
const blocked = (): never => {
  throw new KodaError('runtime.blocked_by_policy');
};
function consent(raw: unknown): unknown {
  if (typeof raw !== 'string') return [];
  try {
    return JSON.parse(raw);
  } catch {
    return [];
  }
}
function subjects(db: Db) {
  const agent = db.conn.prepare<
    [string],
    Scope
  >(`select id agentId,null conversationId,null sessionId,model_id modelId,null hostId,null override
   from agents where id=? and state<>'deleting'`);
  const session = db.conn.prepare<
    [string | null, string],
    Scope
  >(`select a.id agentId,c.id conversationId,s.id sessionId,
   case when a.id=c.lead_agent_id then coalesce(c.model_id,a.model_id) else a.model_id end modelId,
   nullif(s.host_id,'hst_local') hostId,c.permission_mode override from sessions s
   join conversations c on c.id=s.conversation_id and c.active_session_id=s.id
   join agents a on a.id=coalesce(?,c.lead_agent_id) where s.id=? and s.status='active'
   and c.deleted_at is null and a.state in ('active','paused')
   and ${runtimeParticipant}`);
  // The run that is being started opens the session. Every other condition is the one above.
  const opening = db.conn.prepare<
    [string, string, string],
    Scope
  >(`select a.id agentId,c.id conversationId,? sessionId,
   case when a.id=c.lead_agent_id then coalesce(c.model_id,a.model_id) else a.model_id end modelId,
   nullif(c.host_id,'hst_local') hostId,c.permission_mode override
   from conversations c join agents a on a.id=?
   where c.id=? and c.deleted_at is null and a.state in ('active','paused')
   and ${runtimeParticipant}`);
  const thread = db.conn.prepare<
    [string],
    Scope
  >(`select id agentId,null conversationId,null sessionId,model_id modelId,null hostId,null override
   from agents where id=? and state in ('active','paused')`);
  const stored = (agentId?: string, sessionId?: string) => {
    const scope = sessionId
      ? session.get(agentId ?? null, sessionId)
      : agentId
        ? agent.get(agentId)
        : undefined;
    if (!scope && !sessionId && agentId) throw new KodaError('agent.not_found');
    if (!scope || (agentId && scope.agentId !== agentId)) return blocked();
    return scope;
  };
  return {
    stored,
    forRequest({ agentId, sessionId, conversationId, ...opens }: CliRequest): Scope {
      // The first delivery of a sender writes the thread with the run: the agent decides alone.
      if (opens.opensThread) {
        const scope = thread.get(agentId);
        const { hostId } = opens.opensThread;
        return scope ? { ...scope, conversationId, sessionId, hostId } : blocked();
      }
      return opens.opensSession
        ? (opening.get(sessionId, agentId, conversationId) ?? blocked())
        : stored(agentId, sessionId);
    },
  };
}

export function runtimeAccess(d: Access) {
  const { stored: scope, forRequest } = subjects(d.db);
  const { directory } = d.providers;
  function modeOf(s: Scope) {
    const signed = d.signing.effective('agents', s.agentId);
    const agent = PermissionModeSchema.safeParse(signed?.perm_mode).data ?? 'ask';
    return minMode(agent, PermissionModeSchema.safeParse(s.override ?? agent).data ?? 'ask');
  }
  function pick(s: Scope) {
    const model = s.modelId ? directory.model(s.modelId) : undefined;
    if (!model || model.profile.runtime === 'native') return null;
    return routeCredential(d.providers, d.policy, s.agentId, model.id)?.id ?? null;
  }
  function facts(login: InstallFacts, agentId: string, mode: PermissionMode): PolicyFacts {
    const signed = d.signing.effective('agents', agentId);
    return {
      ...login,
      targetKey: login.hostId ?? 'local',
      agentId,
      mode,
      externalAcks: consent(signed?.external_runtime_acks),
    };
  }
  function credential(s: Scope, host: string | null) {
    const id = pick(s);
    if (!id) throw new KodaError('provider.not_found');
    const login = d.installations().facts(id, host);
    const model = s.modelId ? directory.model(s.modelId) : undefined;
    if (
      !model ||
      model.profile.runtime !== login.runtime ||
      model.connectionId !== login.connectionId
    )
      return blocked();
    return login;
  }
  function kind(input: CliChoice): RuntimeKind {
    const model = directory.model(input.modelId);
    if (!model || model.connectionId !== input.connectionId)
      throw new KodaError('model.unavailable');
    return model.profile.runtime;
  }
  function verify(i: CliRequest): CliTarget {
    const subject = forRequest(i);
    if (subject.conversationId !== i.conversationId) return blocked();
    const model = directory.model(i.modelId),
      provider = directory.connection(i.connectionId);
    if (
      !provider?.enabled ||
      !model?.available ||
      !model.enabled ||
      model.connectionId !== i.connectionId
    )
      return blocked();
    const preferred = pick({ ...subject, modelId: i.modelId });
    const id = i.credentialId ?? preferred;
    if (!id) return blocked();
    const chosen = directory.credential(id);
    if (
      !preferred ||
      !chosen ||
      chosen.status === 'error' ||
      chosen.connectionId !== provider.id ||
      chosen.kind !== 'cli' ||
      (i.rotationFrom !== undefined && i.rotationFrom !== preferred) ||
      (id !== preferred && (!chosen.rotateOnLimit || i.rotationFrom !== preferred))
    )
      return blocked();
    if (chosen.status === 'signed-out') throw new KodaError('provider.cli_signed_out');
    const login = d.installations().facts(id, subject.hostId);
    if (
      login.connectionId !== provider.id ||
      login.runtime !== model.profile.runtime ||
      login.hostId !== subject.hostId
    )
      return blocked();
    const own = minMode(i.mode, modeOf(subject));
    const wanted = d.capOf ? minMode(own, d.capOf(i.agentId, id)) : own;
    const { mode, ackId, view } = d.enforcement().dispatch(facts(login, i.agentId, wanted), i);
    const { ackRequired, unenforced } = view.fullAccess;
    const lowered = d.capOf && wanted === 'full-access' && ackRequired;
    const { runtime, credentialId, hostId, installation, revision, mediation, unbridged } = login;
    return {
      runtime,
      credentialId,
      hostId,
      installation,
      revision,
      mediation,
      ...(unbridged ? { unbridged } : {}),
      ...(lowered ? { capped: unenforced.map(({ guardrail }) => guardrail) } : {}),
      mode,
      ackId,
      view,
      providerLabel: provider.name,
    };
  }
  function authorize(i: CliRequest): CliTarget {
    const target = verify(i);
    // Skills are placed for a stored session. Started work never needs one: its text is no command.
    if (i.opensSession) return target;
    const skillsSynced = d.skillsSynced({
      runtime: target.runtime,
      hostId: target.hostId,
      agentId: i.agentId,
      sessionId: i.sessionId,
      external: i.external,
    });
    return { ...target, skillsSynced };
  }
  function current({ opensThread: _thread, ...input }: CliRequest, target: CliTarget) {
    try {
      // A lease validates its own files. Consulting skillsSynced here would call the lease recursively.
      const actual = verify({ ...input, opensSession: false });
      return (
        actual.runtime === target.runtime &&
        actual.hostId === target.hostId &&
        actual.revision === target.revision &&
        actual.credentialId === target.credentialId &&
        actual.mode === target.mode &&
        actual.mediation === target.mediation &&
        actual.installation === target.installation &&
        actual.ackId === target.ackId
      );
    } catch {
      return false;
    }
  }
  return {
    kind,
    authorize,
    current,
    nativeView(agentId: string, hostId?: string, sessionId?: string) {
      const subject = scope(agentId, sessionId);
      const runtime = subject.modelId
        ? directory.model(subject.modelId)?.profile.runtime
        : undefined;
      if (runtime && runtime !== 'native') return;
      if (sessionId && hostId !== undefined && (subject.hostId ?? 'hst_local') !== hostId)
        return blocked();
      return enforcementView(agentId as Id<'agt'>, 'native', hostId ?? subject.hostId ?? 'local');
    },
    agentCredential: (id: string) => pick(scope(id)),
    sessionCredential(agentId: string, sessionId: string) {
      const s = scope(agentId, sessionId),
        id = pick(s);
      return id ? { id, hostId: s.hostId } : null;
    },
    target(target: PolicyTarget) {
      const s = scope(target.agentId, 'sessionId' in target ? target.sessionId : undefined);
      const host = 'sessionId' in target ? s.hostId : (target.hostId ?? null);
      return facts(credential(s, host), s.agentId, modeOf(s));
    },
    capabilities(login: InstallFacts, agentId?: string, sessionId?: string) {
      const mode = agentId ? modeOf(scope(agentId, sessionId)) : 'ask';
      return d.enforcement().capabilities({ ...login, targetKey: login.hostId ?? 'local', mode });
    },
  };
}

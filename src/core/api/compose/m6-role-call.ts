import type { BudgetsService, CallEstimate, KillSwitchService } from '../../guardrails';
import { KodaError } from '../../kernel';
import { sameRole, type ModelPolicyModule, type ResolvedRole } from '../../model-policy';
import type { ConnectionInfo, ProviderDirectory } from '../../providers';
import type {
  ExternalOneShot,
  ExternalRuntime,
  NativeRuntime,
  OneShotRequest,
} from '../../runtimes';
import type { SecretRedactor } from '../../secrets';
import type { UsageLedger } from '../../usage';
import {
  checkInstallation,
  roleLaunches,
  type RoleLaunchDeps,
  type Target,
} from './m6-role-call-launch';
import { bounded, metered, safeFailure } from './m6-role-call-meter';
import type { Kernel } from './types';
export { roleAdapterPorts } from './m6-role-call-launch';

export interface RoleScope {
  forModelId: string;
  role: ResolvedRole;
  current?(): boolean;
}
export interface RoleCallDeps extends RoleLaunchDeps {
  modelPolicy: Pick<ModelPolicyModule, 'pin' | 'policy'>;
  directory: Pick<ProviderDirectory, 'model' | 'connection' | 'credential'>;
  net: Pick<NativeRuntime, 'oneShot'>;
  usage: Pick<UsageLedger, 'record' | 'maxNextCallCost'>;
  kill: Pick<KillSwitchService, 'isEngaged' | 'subscribe'>;
  budgets: Pick<BudgetsService, 'evaluate' | 'overLimit' | 'admit'>;
  estimateTokens(text: string): number;
  redactor: Pick<SecretRedactor, 'containsSecret'>;
  external(): {
    select(
      installation: Target['installation'],
    ): Pick<ExternalRuntime, 'kind' | 'capabilities' | 'oneShot'>;
  };
}
type RoleKernel = Pick<Kernel, 'ids' | 'clock' | 'db' | 'logger'> & {
  opened: { layout: { root: string } };
};
const denied = () => new KodaError('runtime.blocked_by_policy');

function validateCredential(
  d: RoleCallDeps,
  connection: ConnectionInfo,
  role: ResolvedRole,
  agentId: string,
) {
  const id = d.modelPolicy.pin(agentId, role.modelId) ?? connection.defaultCredentialId;
  const credential = id ? d.directory.credential(id) : undefined;
  if (id !== null && (credential?.id !== id || credential.connectionId !== connection.id))
    throw denied();
  if (role.runtime === 'native') {
    if ((credential?.kind ?? connection.defaultCredentialKind) === 'cli') throw denied();
  } else if (
    credential?.kind !== 'cli' ||
    credential.status !== 'ok' ||
    credential.id !== role.cli?.credentialId
  ) {
    throw denied();
  }
}

function destination(d: RoleCallDeps, role: ResolvedRole, agentId: string) {
  const model = d.directory.model(role.modelId);
  if (
    !model?.enabled ||
    !model.available ||
    model.profile.kind !== 'chat' ||
    model.id !== role.modelId
  )
    throw denied();
  const connection = d.directory.connection(model.connectionId);
  if (
    !connection?.enabled ||
    connection.id !== model.connectionId ||
    connection.status !== 'connected'
  )
    throw denied();
  if (role.runtime === 'native' && (role.cli || model.profile.runtime !== 'native')) throw denied();
  validateCredential(d, connection, role, agentId);
  return { model, connection };
}

function allowed(d: RoleCallDeps, estimate: CallEstimate, native: boolean) {
  const { agentId, modelId, inputTokens, maxOutputTokens } = estimate;
  // L09 §5.13 projects native spend. Subscription turns are assessed on reported usage.
  const cost = native
    ? { projectedMicro: d.usage.maxNextCallCost(modelId, inputTokens, maxOutputTokens).micro }
    : {};
  if (d.kill.isEngaged() || d.budgets.overLimit({ modelId, agentId, ...cost })) return false;
  const checked = native ? estimate : { ...estimate, inputTokens: 0, maxOutputTokens: 0 };
  const decision = d.budgets.evaluate(checked);
  return decision.kind === 'ok' && decision.maxOutputTokens >= checked.maxOutputTokens;
}

function purpose(input: OneShotRequest) {
  if (input.purpose === 'title' || input.purpose === 'handoff') return 'title';
  if (input.purpose === 'memory-consolidation' || input.purpose === 'routing') return 'fast';
  throw denied();
}

/** L05 §5.13. A caller supplies P as it was before a possible handoff. */
export function buildRoleCalls(k: RoleKernel, d: RoleCallDeps) {
  const { bind, ...launches } = roleLaunches(k.opened.layout.root, d);
  const root = k.db.conn
    .prepare('select coalesce(root_run_id,id) from runs where id=? and agent_id=?')
    .pluck();
  const agent = k.db.conn.prepare("select 1 from agents where id=? and state!='deleting'");
  function attributed(request: OneShotRequest, signal: AbortSignal) {
    const { agentId, runId, rootRunId } = request.attribution ?? {};
    if (!agentId) throw denied();
    const run = runId ? root.get(runId, agentId) : null;
    if ((runId && typeof run !== 'string') || (rootRunId && rootRunId !== run)) throw denied();
    const attribution = {
      ...request.attribution,
      agentId,
      ...(typeof run === 'string' ? { rootRunId: run } : {}),
    };
    return { ...request, signal, attribution };
  }

  async function permit(modelId: string, agentId: string, tokens: number) {
    return allowed(
      d,
      {
        modelId,
        agentId,
        inputTokens: tokens,
        maxOutputTokens: 2048,
        rootRunId: null,
      },
      false,
    );
  }

  async function run(input: ReturnType<typeof attributed>, scope: RoleScope) {
    const { signal, modelId, maxOutputTokens, attribution } = input;
    const { agentId } = attribution;
    const { forModelId, current: stillValid } = scope;
    const role = { ...scope.role, ...(scope.role.cli ? { cli: { ...scope.role.cli } } : {}) };
    const use = purpose(input);
    const inputTokens = d.estimateTokens(input.system + input.prompt);
    const { model, connection } = destination(d, role, agentId);
    const slug = model.slug;
    function authorize() {
      signal.throwIfAborted();
      if (!agent.get(agentId)) throw denied();
      const current = d.modelPolicy.policy.resolveRole(use, { forModelId, agentId });
      if (role.modelId !== modelId || !sameRole(role, current) || stillValid?.() === false)
        throw denied();
      if (destination(d, role, agentId).model.slug !== slug) throw denied();
      if (
        !allowed(
          d,
          {
            modelId,
            agentId,
            inputTokens,
            maxOutputTokens,
            rootRunId: attribution.rootRunId ?? null,
          },
          role.runtime === 'native',
        )
      )
        throw new KodaError('guardrail.denied');
    }
    authorize();
    if (role.runtime === 'native') {
      const call = {
        ...{ modelId, agentId, inputTokens, maxOutputTokens },
        rootRunId: attribution.rootRunId ?? null,
      };
      // Half a title is no title: it waits for the money that other calls may still need (R5755).
      const admitted = await d.budgets.admit(call, signal, { whole: true });
      signal.throwIfAborted();
      if (admitted.kind !== 'ok') throw new KodaError('guardrail.denied');
      const { settle } = admitted;
      // An abort ends the wait below at once, and the call when its ledger row is written.
      const send = async () => {
        try {
          // It may have waited, and what it was allowed for can be over.
          authorize();
          return await d.net.oneShot({ ...input, settle });
        } finally {
          settle();
        }
      };
      const { text, usage } = await bounded(signal, send());
      return { text, usage };
    }
    if (
      !role.cli ||
      d.redactor.containsSecret(input.prompt) ||
      d.redactor.containsSecret(input.system)
    )
      throw denied();
    const target: Target = { ...role.cli, runtime: role.runtime, connectionId: connection.id };
    const { credentialId } = target;
    const facts = await bounded(signal, d.installs().prepare(credentialId, null));
    checkInstallation(target, facts);
    authorize();
    const adapter = d.external().select(target.installation);
    if (adapter.kind !== target.runtime) throw denied();
    const caps = await bounded(signal, adapter.capabilities({ credentialId }));
    if (!caps.oneShot || !caps.permissionModes.includes('plan') || !caps.models.includes(slug))
      throw new KodaError('runtime.one_shot_unsupported');
    authorize();
    const request: ExternalOneShot = Object.freeze({
      credentialId,
      system: input.system,
      prompt: input.prompt,
      signal,
      maxOutputTokens,
      model: Object.freeze({ slug, effort: null }),
    });
    const release = await bounded(
      signal,
      bind(target, request, agentId, k.ids.next('ses'), authorize),
      (late) => late(),
    );
    try {
      authorize();
      const check = (text: string) => {
        authorize();
        if (d.redactor.containsSecret(text)) throw denied();
      };
      return await metered(k, { input, model, connection, target, usage: d.usage, check }, () =>
        adapter.oneShot(request),
      );
    } finally {
      await release();
    }
  }
  async function oneShot(request: OneShotRequest, scope: RoleScope) {
    const cut = new AbortController();
    const signal = AbortSignal.any([request.signal, cut.signal]);
    const cancel = k.clock.setTimer(60_000, () => cut.abort('timeout'));
    const off = d.kill.subscribe((engaged) => {
      if (engaged) cut.abort('kill');
    });
    try {
      signal.throwIfAborted();
      if (d.kill.isEngaged()) throw new KodaError('guardrail.killed');
      return await run(attributed(request, signal), scope);
    } catch (error) {
      throw safeFailure(error, signal);
    } finally {
      cancel();
      off();
    }
  }
  return { ...launches, permit, oneShot };
}
export type RoleCalls = ReturnType<typeof buildRoleCalls>;

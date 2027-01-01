import type { HeldSecrets } from '../../secrets';
import type { CatalogueModule } from '../../catalogue';
import type { EngineRuns, RunnerPorts } from '../../engine';
import { KodaError } from '../../kernel';
import type { ModelPolicyModule } from '../../model-policy';
import type { Providers } from '../../providers';
import { bundleOwner } from './m10-bundle-owner';
import type { Kernel } from './types';

/** Keep the selected login identity for the runtime-unavailable hold. It cannot authorize a launch. */
export function routeCredential(
  providers: Pick<Providers, 'selection' | 'directory'>,
  policy: Pick<ModelPolicyModule, 'pin'>,
  agentId: string,
  modelId: string,
  unavailable?: ReadonlySet<string>,
) {
  const model = providers.directory.model(modelId);
  if (!model) return null;
  const credentialId = policy.pin(agentId, modelId);
  const selected = providers.selection.selectCredential(
    model.connectionId,
    { credentialId },
    unavailable,
  );
  if (model.profile.runtime === 'native') return selected?.kind === 'cli' ? null : selected;
  if (selected?.kind === 'cli') return selected;
  const pinned =
    credentialId ?? providers.directory.connection(model.connectionId)?.defaultCredentialId;
  if (!pinned || unavailable?.has(pinned)) return null;
  const login = providers.directory.credential(pinned);
  return login?.kind === 'cli' &&
    login.status === 'signed-out' &&
    login.connectionId === model.connectionId
    ? login
    : null;
}
type Routing = NonNullable<RunnerPorts['routing']>;
export function nativeRoutingOf(
  k: Pick<Kernel, 'db' | 'clock'>,
  providers: Providers,
  policy: Pick<ModelPolicyModule, 'pin' | 'fallbacks'> & {
    policy: Pick<ModelPolicyModule['policy'], 'isCrossingHop'>;
  },
  catalogue: { effort: Pick<CatalogueModule['effort'], 'resolve'> },
  held?: Pick<HeldSecrets, 'has'>,
): Routing & {
  activeCredential(runId: string): string | null;
  target: Providers['targets']['target'];
} {
  const find = k.db.conn.prepare('select agent_id, model_id from runs where id = ?');
  const read = (runId: string) =>
    find.get(runId) as { agent_id: string; model_id: string } | undefined;
  const credential = (agentId: string, modelId: string, unavailable?: ReadonlySet<string>) =>
    routeCredential(providers, policy, agentId, modelId, unavailable);
  const owner = bundleOwner(k.db.conn);
  const activeCredential = (runId: string) => {
    const run = read(runId);
    const chosen = run && credential(run.agent_id, run.model_id);
    if (!chosen) return null;
    const { secret } = chosen;
    // On a host, what was lent to one run is not there for another (L24b §5.33.3). A helper works
    // with the bundle and the keys of the run that it began in.
    const has = !held || !secret || held.has(owner(runId) ?? runId, secret);
    return has ? chosen.id : null;
  };
  const history = k.db.conn.prepare(`
    select json_extract(payload, '$.from') as source, json_extract(payload, '$.to') as target
      from session_events where run_id=? and type='model.fallback' order by seq desc limit 1
  `);
  // A hold, tool call or backoff may outlive the permission that authorised the last hop.
  function permitted(
    runId: string,
    agentId: string,
    model: { modelId: string; credentialId: string },
  ) {
    const last = history.get(runId) as { source: string; target: string } | undefined;
    if (!last || last.target !== model.modelId) return true;
    const source = { modelId: last.source, credentialId: policy.pin(agentId, last.source) };
    return (
      !policy.policy.isCrossingHop(source, model) ||
      policy.fallbacks(agentId, runId).some((f) => f.modelId === model.modelId && f.allowCrossing)
    );
  }
  return {
    fallbacks: policy.fallbacks,
    crosses: policy.policy.isCrossingHop,
    permitted,
    rejectCredential: providers.recordAuthFailure,
    limit(model, code, hint) {
      const resetAt =
        hint !== null && hint > k.clock.now()
          ? hint
          : providers.selection.limitResetAt(model.credentialId);
      providers.cooldowns.note(
        model.modelId,
        model.credentialId,
        resetAt,
        code === 'provider.usage_limit',
      );
      return resetAt;
    },
    select({ modelId, agentId, effort }, unavailable) {
      const model = providers.directory.model(modelId);
      if (
        !model?.enabled ||
        !model.available ||
        !providers.directory.connection(model.connectionId)?.enabled
      )
        return null;
      const excluded = new Set(unavailable);
      const { effective: effortForModel } = catalogue.effort.resolve(effort, model.profile.efforts);
      let cooling: ReturnType<Routing['select']> = null;
      // A signed rotation can avoid a cooling credential on this very model.
      for (;;) {
        const selected = credential(agentId, modelId, excluded);
        if (!selected) return cooling;
        const primary =
          excluded.size && model.profile.runtime !== 'native'
            ? credential(agentId, modelId)?.id
            : undefined;
        const candidate = {
          ...(primary && primary !== selected.id ? { rotationFrom: primary } : {}),
          modelId,
          connectionId: model.connectionId,
          credentialId: selected.id,
          runtime: model.profile.runtime,
          effort: effortForModel,
          cooldownUntil:
            selected.status === 'signed-out'
              ? null
              : providers.cooldowns.until(modelId, selected.id),
        };
        if (candidate.cooldownUntil === null) return candidate;
        cooling ??= candidate;
        excluded.add(selected.id);
      }
    },
    activeCredential,
    target(modelId: string, credentialId?: string, runId?: string) {
      if (!runId) return providers.targets.target(modelId, credentialId);
      const run = read(runId);
      if (!run || run.model_id !== modelId) throw new KodaError('model.unavailable');
      const current = credential(run.agent_id, modelId);
      if (!current) throw new KodaError('model.unavailable');
      const chosen = credentialId ?? current.id;
      if (chosen !== current.id && !providers.directory.credential(chosen)?.rotateOnLimit) {
        throw new KodaError('model.unavailable');
      }
      if (!permitted(runId, run.agent_id, { modelId, credentialId: chosen }))
        throw new KodaError('model.unavailable');
      if (providers.directory.credential(chosen)?.kind === 'cli')
        throw new KodaError('provider.subscription_unsupported');
      return providers.targets.target(modelId, chosen);
    },
  };
}

/** L06 row 30a: match the billed credential. A preflight hold has no attempt to look up. */
export function resumeOnTest(
  k: Kernel,
  providers: Providers,
  engine: EngineRuns,
  activeCredential: (runId: string) => string | null,
  credentialTested: (runId: string, heldSince: number) => void,
) {
  const matching = k.db.conn.prepare(
    `select r.id, (select credential_id from usage_events u where u.run_id = r.id and u.purpose = 'chat'
            order by u.rowid desc limit 1) as billed
       from runs r where status = 'held' and hold_reason = 'usage-limit'`,
  );
  const rejected = k.db.conn.prepare(
    "select id, held_since from runs where status='held' and hold_reason='credentials' and held_since is not null",
  );
  return providers.onUserTestPassed((id) => {
    if (!k.db.conn.open || engine.ctx.killSwitch.isEngaged()) return;
    for (const row of rejected.all() as { id: string; held_since: number }[]) {
      if (activeCredential(row.id) === id) credentialTested(row.id, row.held_since);
    }
    const rows = matching.all() as { id: string; billed: string | null }[];
    const ready = rows.filter((row) => (row.billed ?? activeCredential(row.id)) === id);
    if (ready.length === 0) return;
    k.db.write((tx) => {
      for (const row of ready) engine.transitions.apply(row.id, 'resume', 'system', {}, tx);
    });
  });
}

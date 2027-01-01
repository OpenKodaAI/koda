import type { AgentModelRefs } from '../../agents';
import {
  createModelPolicy,
  type DirectoryModel,
  type ModelPolicyModule,
  type PolicyDirectory,
} from '../../model-policy';
import { sourceOfKind, type ModelInfo, type ProviderDirectory } from '../../providers';
import type { ModelPolicyFacade } from '../routes/model-policy';
import type { Kernel } from './types';

function modelOf(m: ModelInfo): DirectoryModel {
  return {
    id: m.id,
    connectionId: m.connectionId,
    kind: m.profile.kind,
    tier: m.profile.tier,
    runtime: m.profile.runtime,
    enabled: m.enabled,
    available: m.available,
  };
}

type ReadInstalls = () => Required<Pick<PolicyDirectory, 'facts'>>;

/**
 * model-policy's narrow read of providers' `ProviderDirectory` (L04 §4.2 status, the L21 source of
 * the default credential, models in list order). Reads are synchronous on the writer connection,
 * so a hook called inside a providers transaction sees its uncommitted rows.
 */
export function policyDirectoryOf(
  dir: ProviderDirectory,
  installs?: ReadInstalls,
): PolicyDirectory {
  const connectionOf = (id: string) => {
    const c = dir.connection(id);
    if (!c) return undefined;
    return {
      id: c.id,
      enabled: c.enabled,
      status: c.status,
      defaultCredentialId: c.defaultCredentialId,
      source: c.defaultCredentialKind === null ? null : sourceOfKind(c.defaultCredentialKind),
    };
  };
  return {
    ...(installs ? { facts: (id: string) => installs().facts(id, null) } : {}),
    connections: () => dir.connections().flatMap((c) => connectionOf(c.id) ?? []),
    connection: connectionOf,
    model(modelId) {
      const m = dir.model(modelId);
      return m ? modelOf(m) : undefined;
    },
    models: (connectionId) => dir.models(connectionId).map(modelOf),
    credential(id) {
      const c = dir.credential(id);
      return c
        ? { id: c.id, connectionId: c.connectionId, status: c.status, source: sourceOfKind(c.kind) }
        : undefined;
    },
  };
}

/**
 * Step 6 of the M2 breakdown §2.5 (package C, L04 §5.8, §5.9): model-policy over the
 * `model_defaults` row and providers' directory (step 5). Agents consume its `catalog` (the
 * `ModelCatalog`, with the crossing rule) and the engine its `modelCheck`; providers calls its
 * `hooks` inside its own transactions. The agents' model references are the agents module's one
 * `AgentModelRefs` implementation.
 */
export function buildModelPolicy(
  k: Pick<Kernel, 'db' | 'feed' | 'clock' | 'events'>,
  deps: {
    directory: ProviderDirectory;
    installs?: ReadInstalls;
    agentRefs: AgentModelRefs;
    /** M's verified read of the R102 consent (adv-m3 tools #2). */
    crossingConsent?: () => boolean;
  },
): ModelPolicyModule {
  return createModelPolicy({
    ...(deps.crossingConsent ? { crossingConsent: deps.crossingConsent } : {}),
    db: k.db,
    feed: k.feed,
    events: k.events,
    clock: k.clock,
    directory: policyDirectoryOf(deps.directory, deps.installs),
    agents: deps.agentRefs,
  });
}

/** The `routes/model-policy.ts` facade over the module's service. */
export function modelPolicyFacade(module: ModelPolicyModule): ModelPolicyFacade {
  const { service } = module;
  return {
    defaults: () => service.defaults(),
    modelUsage: (input) => service.modelUsage(input),
    setDefault: (input, context) => service.setDefault(input, context.principal),
    setFallback: (input, context) => service.setFallback(input, context.principal),
    setDefaultEffort: (input, context) => service.setDefaultEffort(input, context.principal),
  };
}

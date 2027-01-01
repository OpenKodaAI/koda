import type { ChangeFeed, Db, EventStore } from '../db';
import type { Clock } from '../kernel';
import { createAccessLoader, createCatalog, createModelCheck } from './catalog';
import { createHooks } from './hooks';
import type {
  AgentModelRefs,
  DefaultsAccessLoader,
  DefaultsHooks,
  ModelPolicy,
  ModelPolicyService,
  PolicyDirectory,
  PolicyModelCatalog,
  PolicyModelCheck,
} from './ports';
import { isCrossingHop, isReachable, pinnedCredential } from './reach';
import { resolveRole, type ResolveDeps } from './resolve';
import { createService } from './service';
import { createDefaultsStore } from './store';

export interface ModelPolicyDeps {
  db: Db;
  feed: ChangeFeed;
  events: EventStore;
  clock: Clock;
  /**
   * Providers' directory (package B). `null` until providers is composed: then no model is known,
   * so `setDefault` and `setFallback` refuse every model, and `catalog`/`modelCheck` are absent
   * (agents and the engine keep their M1 behaviour: nothing can be checked yet).
   */
  directory: PolicyDirectory | null;
  agents: AgentModelRefs;
  /**
   * L03 §5.14 (R102, adv-m3 tools #2): true when the stored `fallback_allow_crossing` consent of
   * `model_defaults` verifies now. Absent (tests without a row MAC): the stored value is used.
   */
  crossingConsent?: () => boolean;
}

export interface ModelPolicyModule {
  pin(agentId: string, modelId: string): string | null;
  /** Ordered L04 §5.9 proposals with the signed consent read now. */
  fallbacks(agentId: string, runId?: string): { modelId: string; allowCrossing: boolean }[];
  service: ModelPolicyService;
  policy: ModelPolicy;
  hooks: DefaultsHooks;
  accessLoader: DefaultsAccessLoader;
  /** Agents' `ModelCatalog`; undefined without a directory. */
  catalog: PolicyModelCatalog | undefined;
  /** The engine's `ModelCheck`; undefined without a directory. */
  modelCheck: PolicyModelCheck | undefined;
}

/** Builds model-policy (L04 §5.8, §5.9; M2 breakdown §3 C). */
export function createModelPolicy(deps: ModelPolicyDeps): ModelPolicyModule {
  const { db, feed, events, clock, directory: dir, agents } = deps;
  const store = createDefaultsStore({
    db,
    feed,
    events,
    clock,
    ...(deps.crossingConsent ? { crossingConsent: deps.crossingConsent } : {}),
  });
  const defaults = () => store.read();
  const reach = (from: string, to: string, agentId: string | null) =>
    isReachable({ dir, agents, defaults }, from, to, agentId);
  const resolveDeps = (agentId: string | null): ResolveDeps => ({
    dir,
    defaults,
    pin: (modelId) => (agentId === null ? null : pinnedCredential(agents.get(agentId), modelId)),
    reachable: (from, to) => reach(from, to, agentId),
  });
  const policy: ModelPolicy = {
    resolveRole: (role, opts = {}) =>
      resolveRole(
        resolveDeps(opts.agentId ?? null),
        role,
        opts.forModelId === undefined ? {} : { forModelId: opts.forModelId },
      ),
    isReachable: reach,
    isCrossingHop: (from, to) => isCrossingHop(dir, from, to),
  };
  return {
    pin: (agentId, modelId) => pinnedCredential(agents.get(agentId), modelId),
    fallbacks(agentId) {
      const agent = agents.get(agentId);
      const { fallback } = defaults();
      const targets = [];
      if (agent?.fallbackModelId) {
        targets.push({
          modelId: agent.fallbackModelId,
          allowCrossing: agent.fallbackAllowCrossing,
        });
      }
      if (fallback.enabled && fallback.modelId) {
        targets.push({ modelId: fallback.modelId, allowCrossing: fallback.allowCrossing });
      }
      return targets;
    },
    service: createService({ db, feed, store, dir, agents }),
    policy,
    hooks: createHooks({ ...resolveDeps(null), store }),
    accessLoader: createAccessLoader(resolveDeps(null)),
    catalog: dir ? createCatalog({ ...resolveDeps(null), dir }) : undefined,
    modelCheck: dir ? createModelCheck(dir) : undefined,
  };
}

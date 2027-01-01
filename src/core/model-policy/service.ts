import { splitModelId, type ModelDefaults, type Role } from '@koda/contracts/entities/model';
import { ROLES } from '@koda/contracts/entities/model';
import type { Principal } from '@koda/contracts/principal';
import type { CommandResult, ChangeFeed, Db } from '../db';
import { KodaError } from '../kernel';
import type {
  AgentModelRefs,
  ModelPolicyService,
  ModelUsage,
  PolicyDirectory,
  SetDefaultInput,
  SetFallbackInput,
} from './ports';
import { ROLE_COLUMN, type DefaultsColumn, type DefaultsStore } from './store';

/** The five `providers.*` procedures of package C (L04 §3, §5.8, §5.9). */

export interface ServiceDeps {
  db: Db;
  feed: ChangeFeed;
  store: DefaultsStore;
  dir: PolicyDirectory | null;
  agents: AgentModelRefs;
}

/**
 * L06/L04 §6 `model.unavailable`: a chat `models` row with `available = 1` that the user enabled
 * (L10 §5.1, "an enabled profile"), on a connected connection.
 */
export function isAvailable(
  dir: PolicyDirectory | null,
  modelId: string,
  connectionId: string | null,
): boolean {
  const model = dir?.model(modelId);
  if (!model?.available || !model.enabled || model.kind !== 'chat') return false;
  if (connectionId !== null && connectionId !== model.connectionId) return false;
  return dir?.connection(model.connectionId)?.status === 'connected';
}

const AGENTS_MAX = 1_000;

export function crossingFor(previous: ModelDefaults['fallback'], input: SetFallbackInput): boolean {
  const connectionOf = (id: string | null) =>
    id === null ? null : (splitModelId(id)?.connectionId ?? id);
  return (
    input.allowCrossing ??
    (previous.allowCrossing && connectionOf(previous.modelId) === connectionOf(input.modelId))
  );
}

export function createService(deps: ServiceDeps): ModelPolicyService {
  const { db, feed, store, dir, agents } = deps;

  const requireAvailable = (modelId: string) => {
    if (!isAvailable(dir, modelId, splitModelId(modelId)?.connectionId ?? null)) {
      throw new KodaError('model.unavailable', { params: { modelId } });
    }
  };

  /** Writes `set`; returns the defaults and the feed head (unchanged when nothing changed). */
  const commit = (
    set: Partial<Record<DefaultsColumn, string | number | null>>,
    principal: Principal,
    role?: Role,
  ): CommandResult<ModelDefaults> => {
    const changeSeq = db.write((tx) => {
      const before = store.read();
      const seq = store.write(tx, set);
      if (seq === undefined) return feed.head();
      if (role) {
        const after = store.read();
        store.roleChanged(tx, principal, {
          role,
          fromModelId: before[role],
          toModelId: after[role],
        });
      }
      return seq;
    });
    return { value: store.read(), changeSeq };
  };

  return {
    defaults: () => store.read(),

    modelUsage({ modelId }): ModelUsage {
      if (!dir?.model(modelId)) {
        throw new KodaError('provider.model_not_found', { params: { modelId } });
      }
      const out: ModelUsage['agents'] = [];
      for (const agent of agents.referencing(modelId)) {
        if (agent.modelId === modelId) out.push({ id: agent.id, name: agent.name, as: 'primary' });
        if (agent.fallbackModelId === modelId) {
          out.push({ id: agent.id, name: agent.name, as: 'fallback' });
        }
      }
      const stored = store.read();
      return {
        agents: out.slice(0, AGENTS_MAX),
        defaults: ROLES.filter((role) => stored[role] === modelId),
      };
    },

    setDefault(input: SetDefaultInput, principal) {
      if (input.modelId !== null) requireAvailable(input.modelId);
      // The contract refuses null for `chat`/`coding`; checked again for internal callers.
      else if (input.role === 'chat' || input.role === 'coding') {
        throw new KodaError('rpc.invalid_input', { detail: 'only fast and title can be cleared' });
      }
      return commit({ [ROLE_COLUMN[input.role]]: input.modelId }, principal, input.role);
    },

    setFallback(input: SetFallbackInput, principal) {
      if (input.modelId !== null) requireAvailable(input.modelId);
      // §5.9: the consent names one provider. Kept for another model of the same connection
      // when absent; a fallback on another connection (or none) starts without it.
      const allowCrossing = crossingFor(store.read().fallback, input);
      return commit(
        {
          fallback_model_id: input.modelId,
          fallback_enabled: input.enabled ? 1 : 0,
          fallback_allow_crossing: allowCrossing ? 1 : 0,
        },
        principal,
      );
    },

    setDefaultEffort({ effort }, principal) {
      return commit({ effort }, principal);
    },
  };
}

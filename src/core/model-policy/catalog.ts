import { RoleSchema } from '@koda/contracts/entities/model';
import type {
  DefaultsAccessLoader,
  ModelChoice,
  PolicyDirectory,
  PolicyModelCatalog,
  PolicyModelCheck,
} from './ports';
import { endpointsCross, isCrossingHop } from './reach';
import { chain, type ResolveDeps } from './resolve';
import { isAvailable } from './service';

/**
 * What model-policy offers other modules' ports: the agents' `ModelCatalog` (L10 §6 `modelStatus`,
 * §5.1 availability, the crossing of `agents.update`'s `accessFor`), the engine's `ModelCheck`
 * (L06 §3 `model.unavailable`) and the `providers.setDefault` access row.
 */

export function createCatalog(deps: ResolveDeps & { dir: PolicyDirectory }): PolicyModelCatalog {
  const { dir } = deps;
  return {
    status(providerId, modelId) {
      const model = dir.model(modelId);
      // A model the user disabled cannot be called (§5.8): shown like one no longer listed.
      if (!model?.available || !model.enabled || model.connectionId !== providerId) {
        return 'missing';
      }
      return dir.connection(providerId)?.status === 'connected' ? 'ok' : 'provider-disconnected';
    },
    isModelAvailable: (modelId, providerId) => isAvailable(dir, modelId, providerId),
    defaultChat() {
      const model = chain(deps, 'chat');
      return model ? { providerId: model.connectionId, modelId: model.id } : null;
    },
    crosses(from: ModelChoice, to: ModelChoice) {
      // The patch clears the model: no call moves anywhere (L10 §3.2).
      if (to.providerId === null || to.modelId === null) return false;
      // No current model: the agent would run on the default chat model (L10 §5.10), so the
      // hop is from there; with nothing resolvable it cannot be classified (fails closed).
      let fromConnection = from.providerId;
      let fromCredential = from.credentialId;
      if (fromConnection === null || from.modelId === null) {
        const effective = chain(deps, 'chat');
        if (!effective) return true;
        fromConnection = effective.connectionId;
        fromCredential = null;
      }
      return endpointsCross(
        dir,
        { connectionId: fromConnection, credentialId: fromCredential },
        { connectionId: to.providerId, credentialId: to.credentialId },
      );
    },
  };
}

export function createModelCheck(dir: PolicyDirectory): PolicyModelCheck {
  return {
    isAvailable: (modelId, connectionId) => isAvailable(dir, modelId, connectionId),
    hasConnection: (connectionId) => dir.connection(connectionId) !== undefined,
  };
}

/**
 * `providers.setDefault`'s `DefaultsAccessRow` (contract `setDefaultAccess`): whether going from
 * the model the role runs on now to `input.modelId` is a crossing hop. The stored default, else
 * what the role resolves to by the §5.8 chain (an unset `coding` runs on `chat`); with nothing
 * resolvable the hop cannot be classified and counts as crossing. `false` for a cleared role;
 * `undefined` (fails closed) for an input that names no role.
 */
export function createAccessLoader(deps: ResolveDeps): DefaultsAccessLoader {
  return {
    load(input) {
      const fields = typeof input === 'object' && input !== null ? input : {};
      const role = RoleSchema.safeParse('role' in fields ? fields.role : undefined);
      if (!role.success) return undefined;
      const target = 'modelId' in fields ? fields.modelId : undefined;
      if (target !== null && typeof target !== 'string') return undefined;
      if (target === null) return { crosses: false };
      const current = deps.defaults()[role.data] ?? chain(deps, role.data)?.id ?? null;
      if (current === null) return { crosses: true };
      return { crosses: isCrossingHop(deps.dir, { modelId: current }, { modelId: target }) };
    },
  };
}

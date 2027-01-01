import type { Model, Provider } from '@/domain';

export interface ModelGroup {
  provider: Provider;
  models: Model[];
  /** The provider is not connected; only the current model is kept so the value stays visible. */
  offline: boolean;
}

/**
 * Groups offered by the model selector: connected providers with their enabled models. The
 * selected model always stays listed, even when its provider is offline or the model disabled.
 */
export function modelGroups(providers: Provider[], selectedId: string | null): ModelGroup[] {
  const groups: ModelGroup[] = [];
  for (const provider of providers) {
    const connected = provider.enabled && provider.status === 'connected';
    const models = provider.models.filter(
      (model) => (connected && model.enabled && model.available) || model.id === selectedId,
    );
    if (models.length > 0) groups.push({ provider, models, offline: !connected });
  }
  return groups;
}

/** The model with that id and its provider, if any. */
export function findModel(
  providers: Provider[],
  id: string | null,
): { provider: Provider; model: Model } | undefined {
  if (!id) return undefined;
  for (const provider of providers) {
    const model = provider.models.find((m) => m.id === id);
    if (model) return { provider, model };
  }
  return undefined;
}

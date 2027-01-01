import { useMemo } from 'react';
import type { Model, ModelDefaults, Provider, ProviderBrand } from '@/domain';
import type { ModelView, ProviderView } from '@koda/contracts/entities/provider';
import type { ModelDefaults as CoreDefaults } from '@koda/contracts/entities/model';
import { useQuery } from './data/hooks';
import type { QueryStatus } from './data/entry';
import { readQuery } from './data/read';
import { coreModelId, legacyEntityId, legacyModelId } from './legacy/fixture-ids';
import type { Resource } from './use-resource';

/**
 * Providers and models for every screen (L30 §5.3 row "providers", §5.9 row 18): `providers.list`,
 * `providers.models`, `providers.catalogue` and `providers.defaults` through the query cache,
 * mapped to the screens' `Provider` / `Model` views. On the web target the fixture connections
 * and models keep their slugs (`anthropic`, `claude-opus-5-5`) so unmigrated screens still join
 * on them (`legacy/fixture-ids.ts`); desktop shows the Core's ids as they are.
 */

export const PROVIDERS_INPUT = {} as const;
export const CHAT_MODELS_INPUT = { kind: 'chat' } as const;

export function toModelView(row: ModelView): Model {
  return { ...row, id: legacyModelId(row.id), providerId: legacyEntityId(row.providerId) };
}

export function toProviderView(row: ProviderView): Provider {
  const id = legacyEntityId(row.id);
  return {
    ...row,
    id,
    usage: row.usage.map((window) => ({ ...window })),
    credentials: row.credentials.map((credential) => ({ ...credential, connectionId: id })),
    models: row.models.map(toModelView),
  };
}

export function toDefaultsView(row: CoreDefaults): ModelDefaults {
  const map = (id: string | null) => (id ? legacyModelId(id) : null);
  return {
    chat: map(row.chat),
    coding: map(row.coding),
    fast: map(row.fast),
    title: map(row.title),
    fallback: { ...row.fallback, modelId: map(row.fallback.modelId) },
    effort: row.effort,
  };
}

function asResource<T>(status: QueryStatus, data: T | undefined, error: unknown): Resource<T> {
  if (status === 'ready' && data !== undefined) return { status: 'ready', data, error: undefined };
  if (status === 'loading') return { status: 'loading', data: undefined, error: undefined };
  const failure = error instanceof Error ? error : new Error(status);
  return { status: 'error', data: undefined, error: failure };
}

const mapProviders = (rows: readonly ProviderView[]) => rows.map(toProviderView);
const mapModels = (rows: readonly ModelView[]) => rows.map(toModelView);

/** Every connection, the seeded brand rows included (L04 §2.1). */
export function useProviderViews(): Resource<Provider[]> & { refetch: () => Promise<void> } {
  const { status, data, error, refetch } = useQuery('providers.list', PROVIDERS_INPUT, {
    select: mapProviders,
  });
  return useMemo(
    () => ({ ...asResource(status, data, error), refetch }),
    [status, data, error, refetch],
  );
}

/** Every chat model of every connection (`providers.models`, kind `chat`). */
export function useModelViews(): Resource<Model[]> {
  const { status, data, error } = useQuery('providers.models', CHAT_MODELS_INPUT, {
    select: mapModels,
  });
  return useMemo(() => asResource(status, data, error), [status, data, error]);
}

/** What a brand would list if it were connected (the not-connected state, L04 §3). */
export function useCatalogue(brand: ProviderBrand): Resource<Model[]> {
  const { status, data, error } = useQuery('providers.catalogue', { brand }, { select: mapModels });
  return useMemo(() => asResource(status, data, error), [status, data, error]);
}

/** The default model per role, the fallback and the default effort (L04 §5.8). */
export function useModelDefaults(): Resource<ModelDefaults> {
  const { status, data, error } = useQuery('providers.defaults', {}, { select: toDefaultsView });
  return useMemo(() => asResource(status, data, error), [status, data, error]);
}

/** `useProviderViews` for loaders outside React (`Promise.all` of the unmigrated screens). */
export async function loadProviderViews(): Promise<Provider[]> {
  return mapProviders(await readQuery('providers.list', PROVIDERS_INPUT));
}

export async function loadModelViews(): Promise<Model[]> {
  return mapModels(await readQuery('providers.models', CHAT_MODELS_INPUT));
}

export async function loadModelDefaults(): Promise<ModelDefaults> {
  return toDefaultsView(await readQuery('providers.defaults', {}));
}

/** Every model across providers, in provider order. */
export function allModels(providers: readonly Provider[]): Model[] {
  return providers.flatMap((provider) => provider.models);
}

export interface ModelUsageView {
  agents: { id: string; name: string; as: 'primary' | 'fallback' }[];
  defaults: ('chat' | 'coding' | 'fast' | 'title')[];
}

/** Who names a model (`providers.modelUsage`): the drawer's "Used by" (L04 §3). */
export function useModelUsage(modelId: string | null): Resource<ModelUsageView> {
  const { status, data, error } = useQuery(
    'providers.modelUsage',
    { modelId: coreModelId(modelId ?? '') as `prv_${string}:${string}` },
    {
      enabled: modelId !== null,
      select: (value): ModelUsageView => ({
        agents: value.agents.map((agent) => ({ ...agent, id: legacyEntityId(agent.id) })),
        defaults: [...value.defaults],
      }),
    },
  );
  return useMemo(() => asResource(status, data, error), [status, data, error]);
}

/** Every fact of one model with where it comes from (`providers.profile`), for the drawer. */
export function useModelProfile(modelId: string) {
  return useQuery('providers.profile', {
    modelId: coreModelId(modelId) as `prv_${string}:${string}`,
  });
}

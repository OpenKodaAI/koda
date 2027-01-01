import { useMemo } from 'react';
import type { ModelDefaults, Provider } from '@/domain';
import { useModelDefaults, useProviderViews } from '@/services';

/** Defaults before the Core answers (L04 §5.8 fresh state); never shown as data. */
export const EMPTY_DEFAULTS: ModelDefaults = {
  chat: null,
  coding: null,
  fast: null,
  title: null,
  fallback: { modelId: null, enabled: true, allowCrossing: false },
  effort: 'medium',
};

export interface ProvidersData {
  status: 'loading' | 'ready' | 'error';
  providers: Provider[];
  defaults: ModelDefaults;
  error: Error | undefined;
}

/** `providers.list` and `providers.defaults` through the query cache (L30 §5.9 row 18). */
export function useProvidersData(): ProvidersData {
  const list = useProviderViews();
  const defaults = useModelDefaults();
  return useMemo(() => {
    const error = list.error ?? defaults.error;
    const status =
      list.status === 'ready' && defaults.status === 'ready'
        ? 'ready'
        : error
          ? 'error'
          : 'loading';
    return {
      status,
      providers: list.data ?? [],
      defaults: defaults.data ?? EMPTY_DEFAULTS,
      error,
    };
  }, [list, defaults]);
}

/** Every connection; empty until the list arrives. */
export function useProviderList(): Provider[] {
  return useProvidersData().providers;
}

/** The current defaults (`EMPTY_DEFAULTS` until they arrive). */
export function useDefaults(): ModelDefaults {
  return useProvidersData().defaults;
}

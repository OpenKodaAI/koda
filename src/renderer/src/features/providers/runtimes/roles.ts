import type { Model, Provider } from '@/domain';
import { useDataLayer, useQuery } from '@/services';
import { modelRuntime } from '@/shared/models';
import {
  localTarget,
  matchesProvider,
  protocol,
  signedIn,
  type Installation,
} from './installations';

export function canRunOnce(model: Model, provider: Provider, rows: readonly Installation[]) {
  if (
    !provider.enabled ||
    provider.status !== 'connected' ||
    !model.enabled ||
    !model.available ||
    model.kind !== 'chat'
  )
    return false;
  const runtime = modelRuntime(model);
  if (runtime === 'native') return true;
  if (!runtime)
    return provider.auth !== 'subscription' && !provider.credentials.some((c) => c.kind === 'cli');
  return rows.some(
    (entry) =>
      entry.hostId === localTarget &&
      entry.oneShot === true &&
      protocol(entry.kind) === runtime &&
      matchesProvider(entry, provider) &&
      signedIn(entry).some((c) =>
        provider.credentials.some((p) => p.id === c.id && p.kind === 'cli' && p.status === 'ok'),
      ),
  );
}

export function useOneShotProviders(providers: Provider[]) {
  const { data, status } = useQuery('runtimes.list', {});
  const local = useDataLayer().target !== 'pwa';
  const choices = providers.map((provider) => ({
    ...provider,
    models: provider.models.filter((m) =>
      canRunOnce(m, provider, status === 'ready' ? (data ?? []) : []),
    ),
  }));
  return { choices, local, loading: status === 'loading' };
}

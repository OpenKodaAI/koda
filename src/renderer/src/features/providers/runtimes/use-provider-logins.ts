import type { Provider } from '@/domain';
import { useDataLayer, useQuery } from '@/services';
import { localTarget, matchesProvider, usable, type Installation } from './installations';

export function useProviderLogins(provider: Provider) {
  const local = useDataLayer().target !== 'pwa';
  const enabled = provider.credentials.some((credential) => credential.kind === 'cli');
  const { status, data, refetching, refetch } = useQuery('runtimes.list', {}, { enabled });
  const entries: Installation[] = status === 'ready' && !refetching ? (data ?? []) : [];
  const logins = entries
    .filter(
      (entry) => entry.hostId === localTarget && matchesProvider(entry, provider) && usable(entry),
    )
    .flatMap((entry) => entry.credentials.filter((c) => c.hostId === localTarget));
  return { local, logins, refetch };
}

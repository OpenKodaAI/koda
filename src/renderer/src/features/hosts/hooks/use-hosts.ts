import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useDataLayer, useQuery, type HostView } from '@/services';

/** The id of the computer that runs Koda (L24b §2.1). It is always the first host. */
export const LOCAL_HOST = 'hst_local';

/**
 * Every host, the archived and the ones made from `~/.ssh/config` too: a row of the past still
 * needs its name. `hosts` holds only those that work can be sent to.
 */
export function useHosts() {
  const query = useQuery('hosts.list', { includeArchived: true, includeHidden: true });
  const all = query.data;
  const hosts = useMemo(() => all?.filter((host) => !host.archivedAt && !host.hidden), [all]);
  return { query, all, hosts };
}

/**
 * "This computer" is the one that runs Koda. On a phone the words are "your computer": the phone is
 * another machine, and the ports of the desktop are not its own (R5428). For `t(key, here)`.
 */
export function useHere(): { context?: 'phone' } {
  return useDataLayer().target === 'pwa' ? { context: 'phone' } : {};
}

/** The name of a host. An id is never shown: a host that is gone has no name to show. */
export function useHostName(): (id: string | null | undefined) => string {
  const { t } = useTranslation('hosts');
  const here = useHere();
  const { all } = useHosts();
  return (id) => {
    if (!id || id === LOCAL_HOST) return t('thisComputer', here);
    return all?.find((host) => host.id === id)?.name ?? t('unknown');
  };
}

/** The host of a remote thing, and nothing for what is on this computer. */
export function useRemoteHost(id: string | null | undefined): HostView | undefined {
  const { all } = useHosts();
  return id && id !== LOCAL_HOST ? all?.find((host) => host.id === id) : undefined;
}

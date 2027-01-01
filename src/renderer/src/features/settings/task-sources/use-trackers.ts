import { useMemo } from 'react';
import type { SourceLink } from './source-draft';
import { useIntegrationViews } from '@/services/integrations';

export interface TrackerAccount {
  id: SourceLink['accountId'];
  source: SourceLink['source'];
  service: string;
  name: string;
  /** Who acts there, as the service calls them. */
  handle: string;
  connected: boolean;
}

/** The accounts of Linear and Jira, signed out ones too. */
export function useTrackers(): TrackerAccount[] {
  const { data } = useIntegrationViews();
  return useMemo(
    () =>
      (data ?? []).flatMap((item) => {
        const source = item.id === 'linear' || item.id === 'jira' ? item.id : undefined;
        if (!source) return [];
        return item.accounts.map((account) => ({
          id: account.id as SourceLink['accountId'],
          source,
          service: item.name,
          name: account.name,
          handle: account.handle || account.name,
          connected: account.status === 'connected',
        }));
      }),
    [data],
  );
}

export const SERVICE = { linear: 'Linear', jira: 'Jira' } as const;

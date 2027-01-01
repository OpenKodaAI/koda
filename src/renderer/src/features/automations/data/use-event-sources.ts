import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { brandLabel } from '@/design-system/brands';
import { useQuery, type EventCatalogSource, type EventScopeKind } from '@/services';
import { useIntegrationViews } from '@/services/integrations';

/** Koda's own events: they are in the catalogue as a source like the others. */
export const KODA_SOURCE = 'koda';
/** Sources that take names which their catalogue does not list (`EventCatalogSourceSchema`). */
export const OPEN_SOURCES = ['stripe'];

const NONE: EventCatalogSource[] = [];

export function useEventCatalog() {
  const { t } = useTranslation('automations');
  const { data, status } = useQuery('automations.eventCatalog', {});
  const label = (source: string) =>
    source === KODA_SOURCE ? t('form.sourceKoda') : brandLabel(source);
  // A source whose events Koda cannot bring yet offers nothing to pick.
  const sources = data?.filter(({ events }) => events.length > 0) ?? NONE;
  return { sources, ready: status === 'ready', label };
}

export interface AccountOption {
  id: string;
  label: string;
  isDefault: boolean;
}

/** The accounts of a service that can bring its events. */
export function useSourceAccounts(source: EventCatalogSource | undefined): AccountOption[] {
  const { data } = useIntegrationViews();
  return useMemo(() => {
    const accounts = data?.find((row) => row.id === source?.source)?.accounts ?? [];
    return accounts
      .filter(({ id }) => source?.accountIds.includes(id))
      .map(({ id, name, handle, isDefault }) => ({ id, label: name || handle, isDefault }));
  }, [data, source]);
}

export interface ScopeOptions {
  /** `null`: nothing lists them, so the person types the ids of the service. */
  options: { id: string; label: string }[] | null;
  loading: boolean;
}

const byRepo: readonly (EventScopeKind | null)[] = ['repository', 'project'];

/**
 * What a trigger of this kind can watch (L18 §5.7.1): repositories of Koda, teams of Linear. No
 * procedure lists the channels of Slack, the organizations of Sentry or the labels of Gmail.
 */
export function useScopeOptions(
  source: string,
  kind: EventScopeKind | null,
  accountId: string | undefined,
): ScopeOptions {
  const teams = kind === 'team' && source === 'linear' && accountId !== undefined;
  const repos = useQuery('code.listRepos', { limit: 100 }, { enabled: byRepo.includes(kind) });
  const scopes = useQuery(
    'taskSources.scopes',
    { source: 'linear', accountId: (accountId ?? '') as `acc_${string}` },
    { enabled: teams },
  );
  if (byRepo.includes(kind))
    return {
      loading: repos.status === 'loading',
      options: (repos.data?.items ?? [])
        .filter((repo) => repo.host === source)
        .map((repo) => ({ id: repo.id, label: `${repo.owner}/${repo.name}` })),
    };
  if (teams && scopes.status !== 'error')
    return {
      loading: scopes.status === 'loading',
      options: (scopes.data ?? []).map(({ id, name }) => ({ id, label: name })),
    };
  return { options: null, loading: false };
}

const PREFIX: Partial<Record<EventScopeKind, string>> = {
  repository: 'repo:',
  project: 'repo:',
  channel: 'slack-channel:',
};

/** The resource of a webhook subscription (`EventResourceSchema`), or null when it has none here. */
export function resourceOf(
  source: string,
  kind: EventScopeKind | null,
  id: string | undefined,
): string | null {
  if (source === 'stripe') return 'stripe-account';
  const prefix = kind === null ? undefined : PREFIX[kind];
  return prefix && id ? prefix + id : null;
}

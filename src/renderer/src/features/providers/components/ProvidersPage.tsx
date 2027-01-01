import { Cpu } from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { EmptyState, Page, PageHeader, Tabs } from '@/design-system/primitives';
import { errorCode } from '@/services';
import { RightPanelContent, usePageTab, useWayBack } from '@/shared/layout';
import { useProvidersData } from '../lib/data';
import { PROVIDER_PARAM } from '../lib/deep-link';
import { useProviders, type ProvidersTab as Tab } from '../store';
import { ModelDrawer } from './ModelDrawer';
import { ModelsTab } from './ModelsTab';
import { ProvidersSidePanel } from './ProvidersSidePanel';
import { ProvidersSkeleton } from './ProvidersSkeleton';
import { ProvidersTab } from './ProvidersTab';

/** `/providers`: what the team thinks with, and which model does what. */
export function ProvidersPage() {
  const { t } = useTranslation('providers');
  const back = useWayBack(['/providers'], '/settings/providers');
  usePageTab({ title: t('title'), icon: <Cpu strokeWidth={1.75} /> });

  const { status, providers, error } = useProvidersData();
  const code = errorCode(error);
  const tab = useProviders((state) => state.tab);
  const setTab = useProviders((state) => state.setTab);
  const selected = useProviders((state) => state.selectedId);
  const select = useProviders((state) => state.select);
  const ready = status === 'ready';
  const detail = ready && tab === 'providers' && providers.some(({ id }) => id === selected);

  // `?provider=…` (from Settings) opens that provider once; then the parameter goes away.
  const [params, setParams] = useSearchParams();
  const linked = params.get(PROVIDER_PARAM);
  useEffect(() => {
    if (!ready || !linked) return;
    const { setTab: show, select } = useProviders.getState();
    show('providers');
    if (providers.some(({ id }) => id === linked)) select(linked);
    setParams({}, { replace: true });
  }, [ready, linked, providers, setParams]);

  return (
    <Page>
      <PageHeader
        title={t('title')}
        back={
          detail
            ? { label: t('detail.back'), onClick: () => select(null) }
            : { label: t('common:actions.back'), onClick: back }
        }
        tabs={
          detail ? undefined : (
            <Tabs
              value={tab}
              onValueChange={(value) => setTab(value as Tab)}
              label={t('title')}
              items={[
                { value: 'providers', label: t('tabs.providers') },
                { value: 'models', label: t('tabs.models') },
              ]}
            />
          )
        }
      />
      {status === 'error' ? (
        // Not served by this Core (L30 §5.3): the shared "Coming soon" state, never fixtures.
        <EmptyState
          size="sm"
          title={
            code && code !== 'rpc.not_found' ? t(code, { ns: 'errors' }) : t('common:coming_soon')
          }
        />
      ) : !ready ? (
        <ProvidersSkeleton />
      ) : tab === 'providers' ? (
        <ProvidersTab />
      ) : (
        <ModelsTab />
      )}
      <ModelDrawer />
      {ready ? (
        <RightPanelContent kind="overview">
          <ProvidersSidePanel />
        </RightPanelContent>
      ) : null}
    </Page>
  );
}

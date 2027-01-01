import { useTranslation } from 'react-i18next';
import { ProviderIcon } from '@/design-system/brands';
import { providerHref } from '@/features/providers';
import { useProviderViews } from '@/services';
import { ConnectedList } from '../components/ConnectedList';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { ProviderRequests } from './ProviderRequests';

/** Settings → Providers: what is connected and what needs a person, then how requests behave. */
export function ProvidersSection() {
  const { t } = useTranslation('settings');
  const providers = useProviderViews();
  // One that was never connected is not news: it waits on the page of the models.
  const items = providers.data
    ?.filter((p) => p.status !== 'disconnected')
    .map((p) => ({
      id: p.id,
      icon: <ProviderIcon brand={p.brand} label={null} size={20} color />,
      name: p.name,
      href: providerHref(p.id),
      detail: t('summary.models', {
        count: p.models.filter((m) => m.enabled).length,
        auth: p.plan?.name ?? t(`summary.auth.${p.auth}`),
      }),
      problem:
        p.status === 'error'
          ? { tone: 'danger' as const, label: t('common:status.error') }
          : undefined,
    }));

  return (
    <>
      <SettingGroup untitled id="providers">
        <SettingRow
          bare
          id="providersList"
          below={
            <ConnectedList
              items={items}
              unavailable={providers.status === 'error'}
              workingLabel={t('common:status.connected')}
              addTo="/providers"
              addLabel={t('summary.addProvider')}
            />
          }
        />
      </SettingGroup>
      <ProviderRequests />
    </>
  );
}

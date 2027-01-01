import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Mascot } from '@/design-system/mascots';
import { Button, EmptyState } from '@/design-system/primitives';
import { coreEntityId, useProviderViews, useQuery } from '@/services';
import { ReportsState } from '../components/ReportsState';
import { ProviderLimitCard } from './ProviderLimitCard';

/** One card per connected provider that has limits, or a plan whose limits nobody reports. */
export function LimitsTab() {
  const { t } = useTranslation('reports');
  const limits = useQuery('reports.limits', {});
  const providers = useProviderViews();

  if (!limits.data || !providers.data) return <ReportsState query={limits} />;
  const byId = new Map(limits.data.map((row) => [row.providerId as string, row]));
  const shown = providers.data.flatMap((provider) => {
    const row = byId.get(coreEntityId('prv', provider.id));
    const plan = provider.credentials.some((credential) => credential.kind === 'cli');
    if (!row || provider.status !== 'connected') return [];
    return row.windows.length > 0 || plan ? [{ provider, limits: row }] : [];
  });
  if (shown.length === 0) {
    return (
      <EmptyState
        icon={
          <Mascot
            spec={{ seed: 'limits', shape: 'cloud', hue: 'sky', accessory: 'none' }}
            mood="sleeping"
            size="xl"
          />
        }
        title={t('limits.empty')}
        description={t('limits.emptyHint')}
        action={
          <Button asChild variant="primary">
            <Link to="/providers">{t('limits.connect')}</Link>
          </Button>
        }
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-fg-muted">{t('limits.intro')}</p>
      <div className="grid gap-4 lg:grid-cols-2">
        {shown.map((card) => (
          <ProviderLimitCard key={card.provider.id} {...card} />
        ))}
      </div>
    </div>
  );
}

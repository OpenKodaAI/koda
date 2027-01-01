import { useTranslation } from 'react-i18next';
import { ProviderIcon } from '@/design-system/brands';
import type { Provider } from '@/domain';
import type { ProviderLimits } from '@/services';
import { AlertRuleRow } from './AlertRuleRow';
import { LimitWindow } from './LimitWindow';

export interface ProviderLimitCardProps {
  provider: Provider;
  limits: ProviderLimits;
}

/** The limits of one connection with their last periods, and when to notify about them. */
export function ProviderLimitCard({ provider, limits }: ProviderLimitCardProps) {
  const { t } = useTranslation('reports');
  const { providerId, windows, history, rule } = limits;

  return (
    <section aria-label={provider.name} className="flex flex-col gap-5">
      <div className="flex min-w-0 items-center gap-3">
        <ProviderIcon brand={provider.brand} size={24} label={null} className="text-fg" />
        <h2 className="truncate text-base text-fg">
          {provider.name}{' '}
          <span className="text-fg-muted">
            {provider.plan?.name ?? t(`limits.auth.${provider.auth}`)}
          </span>
        </h2>
      </div>
      {windows.length === 0 ? (
        <p className="text-sm text-fg-muted">{t('limits.notReported')}</p>
      ) : null}
      {windows.map((window) => (
        <LimitWindow key={window.id} window={window} history={history[window.id] ?? []} />
      ))}
      <AlertRuleRow providerId={providerId} name={provider.name} rule={rule} />
    </section>
  );
}

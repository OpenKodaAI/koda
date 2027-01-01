import { useTranslation } from 'react-i18next';
import { ProviderIcon } from '@/design-system/brands';
import { Card, CardBody, CardHeader } from '@/design-system/primitives';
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
    <Card>
      <CardHeader className="items-center">
        <div className="flex min-w-0 items-center gap-2.5">
          <ProviderIcon brand={provider.brand} size={20} label={null} className="text-fg" />
          <div className="min-w-0">
            <h2 className="truncate text-sm font-medium text-fg">{provider.name}</h2>
            <div className="truncate text-xs text-fg-muted">
              {provider.plan?.name ?? t(`limits.auth.${provider.auth}`)}
            </div>
          </div>
        </div>
      </CardHeader>
      <CardBody className="flex flex-col gap-4">
        {windows.length === 0 ? (
          <p className="text-sm text-fg-muted">{t('limits.notReported')}</p>
        ) : null}
        {windows.map((window) => (
          <LimitWindow key={window.id} window={window} history={history[window.id] ?? []} />
        ))}
        <AlertRuleRow providerId={providerId} name={provider.name} rule={rule} />
      </CardBody>
    </Card>
  );
}

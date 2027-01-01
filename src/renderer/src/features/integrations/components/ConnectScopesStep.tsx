import { Check, ShieldCheck, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Integration } from '@/domain';
import type { AccountView } from '@/services/integrations';
import { translateMessage } from '@/shared/i18n/translate-message';
import { Badge } from '@/design-system/primitives';
import { useCatalogText } from '../lib/use-catalog-text';
import { BrandTile } from './BrandTile';
import { KodaLink } from './KodaLink';

export interface ConnectScopesStepProps {
  integration: Integration;
  /** Account being signed in again. */
  account?: AccountView;
}

/** Only enabled scopes belong in the connect request. */
export function ConnectScopesStep({ integration, account }: ConnectScopesStepProps) {
  const { t } = useTranslation('integrations');
  const text = useCatalogText();
  const expired = account?.status === 'expired';

  return (
    <div className="flex flex-col gap-4">
      <KodaLink>
        <BrandTile brand={integration.brand} size="xl" />
      </KodaLink>

      {account?.status === 'connected' ? (
        <p className="text-sm break-words text-fg-secondary">
          {account.name} · {account.handle}
        </p>
      ) : account ? (
        <div className="flex items-start gap-2.5 rounded-lg bg-warning-soft p-3">
          <TriangleAlert strokeWidth={1.75} className="mt-0.5 size-4 shrink-0 text-warning" />
          <div className="flex flex-col gap-0.5">
            <span className="text-sm font-medium break-words">
              {expired
                ? t('attention.title')
                : t('core.attention', { name: integration.name, account: account.handle })}
            </span>
            <span className="text-xs break-words text-fg-secondary">
              {account.statusReason
                ? translateMessage(account.statusReason)
                : expired
                  ? t('attention.description', { name: integration.name, account: account.handle })
                  : null}
            </span>
            {expired && account.statusReason ? (
              <span className="text-xs break-words">{account.handle}</span>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="flex flex-col gap-2">
        <p className="text-xs font-medium text-fg-secondary">
          {t('connect.willBeAble', { name: integration.name })}
        </p>
        <ul className="flex flex-col gap-1.5">
          {integration.scopes
            .filter((scope) => scope.granted)
            .map((scope) => (
              <li key={scope.id} className="flex items-start gap-2">
                <Check strokeWidth={1.75} className="mt-0.5 size-3.5 shrink-0 text-success" />
                <span className="flex min-w-0 flex-col">
                  <span className="flex items-center gap-1.5 text-sm">
                    {text.scope(integration.id, scope).label}
                    {scope.risky ? (
                      <Badge tone="warning" size="sm" dot>
                        {t('risky')}
                      </Badge>
                    ) : null}
                  </span>
                  <span className="text-xs text-fg-muted">
                    {text.scope(integration.id, scope).description}
                  </span>
                </span>
              </li>
            ))}
        </ul>
      </div>

      <p className="flex items-center gap-1.5 text-xs text-fg-muted">
        <ShieldCheck strokeWidth={1.75} className="size-3.5 shrink-0" />
        {t('connect.changeLater')}
      </p>
    </div>
  );
}

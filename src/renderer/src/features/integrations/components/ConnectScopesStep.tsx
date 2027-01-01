import { Check, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Integration } from '@/domain';
import type { AccountView } from '@/services/integrations';
import { translateMessage } from '@/shared/i18n/translate-message';
import { InfoTip } from '@/design-system/primitives';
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
  const scopes = integration.scopes.filter((scope) => scope.granted);

  return (
    <div className="flex flex-col gap-6">
      <KodaLink>
        <BrandTile brand={integration.brand} size="xl" />
      </KodaLink>

      {account?.status === 'connected' ? (
        <p className="text-sm break-words text-fg-secondary">
          {account.name} · {account.handle}
        </p>
      ) : account ? (
        <div className="flex items-start gap-2.5 rounded-xl bg-warning-soft p-4">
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

      {scopes.length > 0 ? (
        <ul
          aria-label={t('connect.willBeAble', { name: integration.name })}
          className="flex flex-col gap-2"
        >
          {scopes.map((scope) => {
            const { label, description } = text.scope(integration.id, scope);
            return (
              <li key={scope.id} className="group/tip flex items-center gap-2.5 text-base">
                {scope.risky ? (
                  <TriangleAlert
                    strokeWidth={1.75}
                    aria-label={t('risky')}
                    className="size-4 shrink-0 text-warning"
                  />
                ) : (
                  <Check aria-hidden strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" />
                )}
                {label}
                <InfoTip>{description}</InfoTip>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

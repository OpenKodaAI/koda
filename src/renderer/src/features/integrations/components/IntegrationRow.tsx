import { Check, Server } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { automationsFeature } from '@/features/automations';
import type { CatalogueItem } from '@/services/integrations';
import { Button, IconButton } from '@/design-system/primitives';
import { translateMessage } from '@/shared/i18n/translate-message';
import { useCatalogText } from '../lib/use-catalog-text';
import { pillAction } from '../lib/pill';
import { useIntegrations } from '../store';
import { BrandTile } from './BrandTile';
import { CatalogRow } from './CatalogRow';

function useRowAction(integration: CatalogueItem) {
  const { t } = useTranslation('integrations');
  const navigate = useNavigate();
  const text = useCatalogText();

  const { openConnect, setMcpDialogOpen } = useIntegrations();

  const { id, kind, accounts, available } = integration;
  const broken = accounts.find((row) => row.status !== 'connected');
  const alternative =
    !available || broken?.statusReason?.key === 'integrations.vendor_auth_changed';
  const link = kind === 'link';
  const act = () => {
    if (link) {
      automationsFeature.commands
        ?.find((action) => action.id === 'automations.newWebhook')
        ?.run({ navigate });
      return;
    }
    if (alternative) {
      setMcpDialogOpen(true, id);
      return;
    }
    openConnect(id, broken ? { kind: 'reconnect', accountId: broken.id } : { kind: 'new' });
  };
  const label = link
    ? t('core.webhooks')
    : alternative
      ? t('noResults.addMcp')
      : broken
        ? t('attention.reconnect')
        : t('common:actions.connect');
  const description = broken?.statusReason
    ? translateMessage(broken.statusReason)
    : broken
      ? t('core.accountAttention', { account: broken.handle })
      : !available
        ? t('core.later')
        : text.description(integration);
  return { act, label, description, broken, alternative, link };
}
export function IntegrationRow({ integration }: { integration: CatalogueItem }) {
  const { t } = useTranslation('integrations');
  const { openDrawer } = useIntegrations();
  const { id, name, accounts, available, kind } = integration;
  const { act, label, description, broken, alternative, link } = useRowAction(integration);
  return (
    <CatalogRow
      tile={<BrandTile brand={integration.brand} size="lg" />}
      name={name}
      description={description}
      tone={broken ? 'warning' : undefined}
      onOpen={accounts.length ? () => openDrawer(id) : act}
      extra={
        !accounts.length && available && kind !== 'link' ? (
          <IconButton size="sm" label={t('core.hosts')} onClick={() => openDrawer(id)}>
            <Server strokeWidth={1.75} />
          </IconButton>
        ) : undefined
      }
      action={
        accounts.length && !broken ? (
          <span className="pointer-events-none flex items-center gap-1.5 px-2 text-sm text-fg-muted">
            <Check strokeWidth={2} className="size-3.5" aria-hidden />
            {accounts.length > 1
              ? t('row.accounts', { count: accounts.length })
              : t('status.connected')}
          </span>
        ) : (
          <Button
            size="sm"
            variant="secondary"
            className={pillAction}
            onClick={act}
            aria-label={
              alternative || link
                ? `${label} · ${name}`
                : t(broken ? 'row.reconnectLabel' : 'row.connectLabel', { name })
            }
          >
            {label}
          </Button>
        )
      }
    />
  );
}

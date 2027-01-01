import { Server } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { automationsFeature } from '@/features/automations';
import type { CatalogueItem } from '@/services/integrations';
import { Button, IconButton, StatusDot } from '@/design-system/primitives';
import { translateMessage } from '@/shared/i18n/translate-message';
import { useCatalogText } from '../lib/use-catalog-text';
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
/** An app: connected with its state, or there to be connected with one press on the row. */
export function IntegrationRow({ integration }: { integration: CatalogueItem }) {
  const { t } = useTranslation('integrations');
  const { openDrawer } = useIntegrations();
  const { id, name, accounts, available, kind } = integration;
  const { act, label, description, broken, alternative, link } = useRowAction(integration);
  const actionName =
    alternative || link
      ? `${label} · ${name}`
      : t(broken ? 'row.reconnectLabel' : 'row.connectLabel', { name });
  const settled = accounts.length > 0;
  return (
    <CatalogRow
      tile={<BrandTile brand={integration.brand} size="md" />}
      name={name}
      description={description}
      tone={broken ? 'warning' : undefined}
      onOpen={settled ? () => openDrawer(id) : act}
      openLabel={settled ? undefined : actionName}
      extra={
        !settled && available && kind !== 'link' ? (
          <IconButton size="sm" label={t('core.hosts')} onClick={() => openDrawer(id)}>
            <Server strokeWidth={1.75} />
          </IconButton>
        ) : undefined
      }
      action={
        broken ? (
          <Button size="sm" variant="secondary" onClick={act} aria-label={actionName}>
            {label}
          </Button>
        ) : settled ? (
          <span className="pointer-events-none flex items-center gap-2 px-2 text-sm text-fg-muted">
            {accounts.length > 1 ? t('row.accounts', { count: accounts.length }) : null}
            <StatusDot tone="success" size={6} label={t('status.connected')} />
          </span>
        ) : undefined
      }
    />
  );
}

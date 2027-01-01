import { useTranslation } from 'react-i18next';
import type { Integration } from '@/domain';
import { changeIntegration } from '../lib/commands';
import { Badge, Switch } from '@/design-system/primitives';
import { useCatalogText } from '../lib/use-catalog-text';
import { useIntegrations } from '../store';
import { DrawerSection } from './DrawerSection';

export interface PermissionsSectionProps {
  integration: Integration;
}

/** Scopes as switch rows; risky ones are flagged. */
export function PermissionsSection({ integration }: PermissionsSectionProps) {
  const { t } = useTranslation('integrations');
  const text = useCatalogText();
  const openConnect = useIntegrations((state) => state.openConnect);
  const toggleScope = async (scopeId: string, enabled: boolean) => {
    const result = await changeIntegration('integrations.setScopeEnabled', {
      id: integration.id,
      scopeId,
      enabled,
    });
    const accountId = result?.reconsent?.[0];
    if (accountId) openConnect(integration.id, { kind: 'reconnect', accountId });
  };
  const granted = integration.scopes.filter((scope) => scope.granted).length;

  return (
    <DrawerSection
      title={t('drawer.permissions')}
      meta={t('drawer.permissionsCount', { granted, total: integration.scopes.length })}
    >
      <ul className="flex flex-col divide-y divide-line">
        {integration.scopes.map((scope) => {
          const id = `scope-${integration.id}-${scope.id}`;
          return (
            <li key={scope.id} className="flex items-start gap-3 py-2.5">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <label htmlFor={id} className="flex items-center gap-1.5 text-sm font-medium">
                  {text.scope(integration.id, scope).label}
                  {scope.risky ? (
                    <Badge tone="warning" size="sm" dot>
                      {t('risky')}
                    </Badge>
                  ) : null}
                </label>
                <span className="text-xs text-fg-muted">
                  {text.scope(integration.id, scope).description}
                </span>
              </div>
              <Switch
                id={id}
                size="sm"
                className="mt-0.5"
                checked={scope.granted}
                onCheckedChange={(enabled) => toggleScope(scope.id, enabled)}
              />
            </li>
          );
        })}
      </ul>
    </DrawerSection>
  );
}

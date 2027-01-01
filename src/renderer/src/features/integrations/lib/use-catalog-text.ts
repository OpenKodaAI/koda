import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { Integration, IntegrationScope } from '@/domain';

/** i18n key segment for a catalog id (scope ids hold ':' and '.', which i18next treats as separators). */
const keyOf = (id: string) => id.replace(/[^a-zA-Z0-9_-]/g, '_');

export interface CatalogText {
  description: (integration: Pick<Integration, 'id' | 'description'>) => string;
  scope: (
    integrationId: string,
    scope: Pick<IntegrationScope, 'id' | 'label' | 'description'>,
  ) => { label: string; description: string };
}

/** Catalog copy (descriptions, scope names) in the current language, with the served text as fallback. */
export function useCatalogText(): CatalogText {
  const { t } = useTranslation('integrations');
  return useMemo(
    () => ({
      description: (integration) =>
        t(`catalog.${keyOf(integration.id)}.description`, {
          defaultValue: integration.description,
        }),
      scope: (integrationId, scope) => {
        const base = `catalog.${keyOf(integrationId)}.scopes.${keyOf(scope.id)}`;
        return {
          label: t(`${base}.label`, { defaultValue: scope.label }),
          description: t(`${base}.description`, { defaultValue: scope.description }),
        };
      },
    }),
    [t],
  );
}

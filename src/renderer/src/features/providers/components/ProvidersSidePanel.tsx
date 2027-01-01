import { useTranslation } from 'react-i18next';
import { knownWindows } from '@/shared/models';
import { ModelIcon } from '@/design-system/brands';
import { Meter, Stat } from '@/design-system/primitives';
import { formatPercent } from '@/shared/lib/format';
import { useUsageLabel } from '../lib/use-usage-label';
import { useProvidersData } from '../lib/data';
import { allModels, useProviders } from '../store';
import { defaultRoles } from '../lib/role-icons';
import { ProviderGlyph } from './ProviderGlyph';

/** Right panel: model counts, limits across providers and current defaults. */
export function ProvidersSidePanel() {
  const { t } = useTranslation('providers');
  const usageLabel = useUsageLabel();
  const { providers, defaults } = useProvidersData();
  const select = useProviders((state) => state.select);
  const setTab = useProviders((state) => state.setTab);
  const models = allModels(providers);
  const connected = providers.filter((provider) => provider.status === 'connected');
  const withUsage = connected.filter((provider) => knownWindows(provider.usage).length > 0);

  return (
    <div className="flex flex-col gap-6 p-4 text-sm">
      <div className="grid grid-cols-2 gap-3">
        <Stat
          label={t('panel.enabled')}
          value={models.filter((model) => model.enabled).length}
          hint={t('panel.ofModels', { total: models.length })}
        />
        <Stat
          label={t('panel.providers')}
          value={connected.length}
          hint={t('panel.ofProviders', { total: providers.length })}
        />
      </div>

      <section className="flex flex-col gap-3">
        <h2 className="text-2xs font-medium text-fg-muted">{t('panel.limits')}</h2>
        {withUsage.map((provider) => (
          <button
            key={provider.id}
            type="button"
            onClick={() => {
              setTab('providers');
              select(provider.id);
            }}
            className="-mx-2 flex flex-col gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-hover"
          >
            <span className="flex items-center gap-2 font-medium">
              <ProviderGlyph provider={provider} size="sm" />
              {provider.name}
            </span>
            {knownWindows(provider.usage).map((window) => (
              <span key={window.id} className="flex items-center gap-2 text-xs">
                <span className="w-24 shrink-0 truncate text-fg-muted">{usageLabel(window)}</span>
                <Meter
                  value={window.used}
                  aria-label={`${provider.name} ${usageLabel(window)}`}
                  className="flex-1"
                />
                <span className="w-9 shrink-0 text-right text-fg-secondary tabular">
                  {formatPercent(window.used)}
                </span>
              </span>
            ))}
          </button>
        ))}
      </section>

      <section className="flex flex-col gap-1">
        <h2 className="pb-1 text-2xs font-medium text-fg-muted">{t('panel.defaults')}</h2>
        {defaultRoles.map((role) => {
          const model = models.find((item) => item.id === defaults[role]);
          return (
            <div key={role} className="flex h-7 items-center justify-between gap-2">
              <span className="text-fg-muted">{t(`defaults.roles.${role}.title`)}</span>
              <span className="flex min-w-0 items-center gap-1.5 font-medium">
                {model ? <ModelIcon model={model.slug} size={14} label={null} color /> : null}
                <span className="truncate">{model?.name ?? '—'}</span>
              </span>
            </div>
          );
        })}
      </section>
    </div>
  );
}

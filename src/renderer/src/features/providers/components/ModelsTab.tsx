import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ProviderIcon } from '@/design-system/brands';
import { EmptyState, PageBody } from '@/design-system/primitives';
import { Mascot } from '@/design-system/mascots';
import {
  emptyFilter,
  filterModels,
  sortModels,
  type ModelFilter,
  type ModelSort,
} from '../lib/models';
import { useProviderList } from '../lib/data';
import { allModels } from '../store';
import { DefaultsSection } from './DefaultsSection';
import { ModelFilters } from './ModelFilters';
import { ModelRow } from './ModelRow';

const puzzled = { seed: 'models-none', shape: 'bean', hue: 'sky', accessory: 'none' } as const;

/** Which model does what, then every model under its provider. */
export function ModelsTab() {
  const { t } = useTranslation('providers');
  const providers = useProviderList();
  const [filter, setFilter] = useState<ModelFilter>(emptyFilter);
  const [sort, setSort] = useState<ModelSort>({ key: 'name', direction: 'asc' });

  const rows = useMemo(() => {
    const names = Object.fromEntries(providers.map((provider) => [provider.id, provider.name]));
    return sortModels(filterModels(allModels(providers), filter, names), sort);
  }, [providers, filter, sort]);
  const groups = providers
    .map((provider) => ({
      provider,
      models: rows.filter((model) => model.providerId === provider.id),
    }))
    .filter((group) => group.models.length > 0);

  return (
    <PageBody maxWidth="md" className="@container flex flex-col gap-12 px-8 pt-8 pb-16">
      <DefaultsSection />
      <section aria-labelledby="models-all" className="flex flex-col gap-6">
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <h2 id="models-all" className="text-sm text-fg-muted">
            {t('models.all')}
          </h2>
          <ModelFilters
            providers={providers}
            filter={filter}
            onFilterChange={setFilter}
            sort={sort}
            onSortChange={setSort}
            count={rows.length < allModels(providers).length ? rows.length : undefined}
          />
        </div>
        {groups.length === 0 ? (
          <EmptyState
            icon={<Mascot spec={puzzled} mood="thinking" size="xl" />}
            title={t('models.noMatch')}
            description={t('models.noMatchHint')}
          />
        ) : (
          groups.map(({ provider, models }) => (
            <section
              key={provider.id}
              aria-labelledby={`models-${provider.id}`}
              className="flex flex-col gap-1"
            >
              <h3
                id={`models-${provider.id}`}
                className="flex items-center gap-2 text-sm text-fg-secondary"
              >
                <ProviderIcon brand={provider.brand} size={16} label={null} color />
                {provider.name}
                {provider.status !== 'connected' ? (
                  <span className="text-xs font-normal text-fg-muted">
                    {t(`models.groupStatus.${provider.status}`)}
                  </span>
                ) : null}
              </h3>
              <ul className="flex flex-col">
                {models.map((model) => (
                  <ModelRow key={model.id} model={model} provider={provider} />
                ))}
              </ul>
            </section>
          ))
        )}
      </section>
    </PageBody>
  );
}

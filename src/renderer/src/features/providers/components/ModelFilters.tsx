import { ArrowDownWideNarrow, ArrowUpNarrowWide } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Provider } from '@/domain';
import { IconButton, SearchInput, Select } from '@/design-system/primitives';
import { capabilities, type ModelFilter, type ModelSort, type ModelSortKey } from '../lib/models';

export interface ModelFiltersProps {
  providers: Provider[];
  filter: ModelFilter;
  onFilterChange: (filter: ModelFilter) => void;
  sort: ModelSort;
  onSortChange: (sort: ModelSort) => void;
  /** Matching models, shown only while a filter narrows the list. */
  count?: number;
}

const sortKeys: ModelSortKey[] = ['name', 'input', 'output', 'context'];

/** Search, provider and capability filters and sort for the Models tab. */
export function ModelFilters({
  providers,
  filter,
  onFilterChange,
  sort,
  onSortChange,
  count,
}: ModelFiltersProps) {
  const { t } = useTranslation('providers');
  const set = (patch: Partial<ModelFilter>) => onFilterChange({ ...filter, ...patch });

  return (
    <>
      <SearchInput
        size="sm"
        value={filter.query}
        onValueChange={(query) => set({ query })}
        placeholder={t('models.search')}
        aria-label={t('models.search')}
        clearLabel={t('common:actions.clear')}
        containerClassName="w-48 min-w-32 shrink!"
      />
      <Select
        size="sm"
        aria-label={t('models.filters.provider')}
        value={filter.providerId}
        onValueChange={(providerId) => set({ providerId })}
        className="w-auto min-w-36 gap-2"
        options={[
          { value: 'all', label: t('models.filters.allProviders') },
          ...providers.map((provider) => ({ value: provider.id, label: provider.name })),
        ]}
      />
      <Select
        size="sm"
        aria-label={t('models.filters.capability')}
        value={filter.capability}
        onValueChange={(capability) => set({ capability: capability as ModelFilter['capability'] })}
        className="w-auto min-w-36 gap-2"
        options={[
          { value: 'all', label: t('models.filters.anyCapability') },
          ...capabilities.map((capability) => ({
            value: capability,
            label: t(`capability.${capability}`),
          })),
        ]}
      />
      <span className="ml-auto shrink-0 text-xs whitespace-nowrap text-fg-muted tabular">
        {count === undefined ? null : t('models.count', { count })}
      </span>
      <Select
        size="sm"
        aria-label={t('models.sort.label')}
        value={sort.key}
        onValueChange={(key) => onSortChange({ ...sort, key: key as ModelSortKey })}
        className="w-auto min-w-36 gap-2"
        options={sortKeys.map((key) => ({ value: key, label: t(`models.sort.${key}`) }))}
      />
      <IconButton
        size="sm"
        variant="ghost"
        label={sort.direction === 'asc' ? t('models.sort.asc') : t('models.sort.desc')}
        onClick={() =>
          onSortChange({ ...sort, direction: sort.direction === 'asc' ? 'desc' : 'asc' })
        }
      >
        {sort.direction === 'asc' ? (
          <ArrowUpNarrowWide strokeWidth={1.75} />
        ) : (
          <ArrowDownWideNarrow strokeWidth={1.75} />
        )}
      </IconButton>
    </>
  );
}

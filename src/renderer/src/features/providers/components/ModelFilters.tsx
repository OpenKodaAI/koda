import { ListFilter } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Provider } from '@/domain';
import {
  Button,
  Menu,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  SearchInput,
} from '@/design-system/primitives';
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

/** What each order is for: the cheapest first, the longest context first. */
const sorts: readonly ModelSort[] = [
  { key: 'name', direction: 'asc' },
  { key: 'input', direction: 'asc' },
  { key: 'output', direction: 'asc' },
  { key: 'context', direction: 'desc' },
];

/** A search, and one menu for the provider, the capability and the order. */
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
  const provider = providers.find(({ id }) => id === filter.providerId);
  const narrowed = [
    provider?.name,
    filter.capability === 'all' ? undefined : t(`capability.${filter.capability}`),
  ].filter(Boolean);

  return (
    <div className="flex items-center gap-2">
      {count === undefined ? null : (
        <span className="text-sm whitespace-nowrap text-fg-muted tabular">
          {t('models.count', { count })}
        </span>
      )}
      <SearchInput
        size="sm"
        value={filter.query}
        onValueChange={(query) => set({ query })}
        placeholder={t('models.search')}
        aria-label={t('models.search')}
        clearLabel={t('common:actions.clear')}
        containerClassName="w-44 min-w-28"
      />
      <Menu
        align="end"
        trigger={
          <Button size="sm" variant="ghost" icon={<ListFilter strokeWidth={1.75} />}>
            {narrowed.length > 0 ? narrowed.join(', ') : t('models.filters.label')}
          </Button>
        }
      >
        <MenuLabel>{t('models.filters.provider')}</MenuLabel>
        <MenuRadioGroup
          value={filter.providerId}
          onValueChange={(providerId) => set({ providerId })}
        >
          <MenuRadioItem value="all">{t('models.filters.allProviders')}</MenuRadioItem>
          {providers
            .filter(({ models }) => models.length > 0)
            .map(({ id, name }) => (
              <MenuRadioItem key={id} value={id}>
                {name}
              </MenuRadioItem>
            ))}
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuLabel>{t('models.filters.capability')}</MenuLabel>
        <MenuRadioGroup
          value={filter.capability}
          onValueChange={(value) => set({ capability: value as ModelFilter['capability'] })}
        >
          <MenuRadioItem value="all">{t('models.filters.anyCapability')}</MenuRadioItem>
          {capabilities.map((capability) => (
            <MenuRadioItem key={capability} value={capability}>
              {t(`capability.${capability}`)}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuLabel>{t('models.sort.label')}</MenuLabel>
        <MenuRadioGroup
          value={sort.key}
          onValueChange={(key) =>
            onSortChange(sorts.find((item) => item.key === (key as ModelSortKey)) ?? sort)
          }
        >
          {sorts.map(({ key }) => (
            <MenuRadioItem key={key} value={key}>
              {t(`models.sort.${key}`)}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </Menu>
    </div>
  );
}

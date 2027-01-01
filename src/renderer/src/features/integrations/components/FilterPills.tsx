import { ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Menu, MenuItem } from '@/design-system/primitives';
import { moreFilters, pillFilters, type CatalogFilter } from '../lib/filter';
import { FilterPill } from './FilterPill';

export interface FilterPillsProps {
  value: CatalogFilter;
  onValueChange: (value: CatalogFilter) => void;
}

/** One row of category pills; the less used ones sit under "More". */
export function FilterPills({ value, onValueChange }: FilterPillsProps) {
  const { t } = useTranslation('integrations');
  const moreSelected = moreFilters.includes(value);

  return (
    <div role="group" aria-label={t('filters.label')} className="flex flex-wrap items-center gap-2">
      {pillFilters.map((filter) => (
        <FilterPill key={filter} selected={value === filter} onClick={() => onValueChange(filter)}>
          {t(`filters.${filter}`)}
        </FilterPill>
      ))}
      <Menu
        align="start"
        trigger={
          <FilterPill selected={moreSelected} aria-haspopup="menu">
            {moreSelected ? t(`filters.${value}`) : t('filters.more')}
            <ChevronDown strokeWidth={1.75} className="size-3.5" aria-hidden />
          </FilterPill>
        }
      >
        {moreFilters.map((filter) => (
          <MenuItem key={filter} onSelect={() => onValueChange(filter)}>
            {t(`filters.${filter}`)}
          </MenuItem>
        ))}
      </Menu>
    </div>
  );
}

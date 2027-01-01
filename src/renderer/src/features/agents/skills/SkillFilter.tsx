import { useTranslation } from 'react-i18next';
import { libraryFilters, type LibraryFilter } from '../lib/skills';
import { FilterPill } from './FilterPill';

export interface SkillFilterPillsProps {
  value: LibraryFilter;
  onValueChange: (value: LibraryFilter) => void;
}

/** All · Global · By agent · Built-in. */
export function SkillFilterPills({ value, onValueChange }: SkillFilterPillsProps) {
  const { t } = useTranslation('agents');
  return (
    <div
      role="group"
      aria-label={t('skills.filters.label')}
      className="flex flex-wrap items-center gap-2"
    >
      {libraryFilters.map((filter) => (
        <FilterPill key={filter} selected={value === filter} onClick={() => onValueChange(filter)}>
          {t(`skills.filters.${filter}`)}
        </FilterPill>
      ))}
    </div>
  );
}

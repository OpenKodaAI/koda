import { useTranslation } from 'react-i18next';
import { Tabs } from '@/design-system/primitives';
import { libraryFilters, type LibraryFilter } from '../lib/skills';

export interface SkillFilterProps {
  value: LibraryFilter;
  onValueChange: (value: LibraryFilter) => void;
}

/** All · Global · By agent · Built-in. */
export function SkillFilter({ value, onValueChange }: SkillFilterProps) {
  const { t } = useTranslation('agents');
  return (
    <Tabs
      label={t('skills.filters.label')}
      value={value}
      onValueChange={(next) => onValueChange(next as LibraryFilter)}
      items={libraryFilters.map((filter) => ({
        value: filter,
        label: t(`skills.filters.${filter}`),
      }))}
    />
  );
}

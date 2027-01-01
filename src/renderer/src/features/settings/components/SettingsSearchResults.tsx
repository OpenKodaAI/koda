import { useTranslation } from 'react-i18next';
import { Mascot } from '@/design-system/mascots';
import { Button, EmptyState } from '@/design-system/primitives';
import type { SettingsSectionId } from '../lib/settings-index';
import { SettingsSectionView } from './SettingsSectionView';

export interface SettingsSearchResultsProps {
  query: string;
  sections: SettingsSectionId[];
  onClear: () => void;
}

/** Matching rows from every section, or a friendly empty state. */
export function SettingsSearchResults({ query, sections, onClear }: SettingsSearchResultsProps) {
  const { t } = useTranslation('settings');

  if (sections.length === 0) {
    return (
      <EmptyState
        className="py-20"
        icon={
          <Mascot
            spec={{ seed: 'settings-search', shape: 'cloud', hue: 'sky', accessory: 'none' }}
            mood="thinking"
            size="xl"
          />
        }
        title={t('search.emptyTitle', { query: query.trim() })}
        description={t('search.emptyHint')}
        action={
          <Button variant="secondary" onClick={onClear}>
            {t('search.clear')}
          </Button>
        }
      />
    );
  }

  return (
    <div className="flex flex-col gap-10">
      {sections.map((section) => (
        <SettingsSectionView key={section} section={section} compact />
      ))}
    </div>
  );
}

import { useTranslation } from 'react-i18next';
import { PageNav } from '@/design-system/primitives';
import {
  settingsBreaks,
  settingsPages,
  type SettingsPageEntry,
  type SettingsPageId,
} from '../lib/settings-index';

export interface SettingsNavProps {
  /** The open page; none while a search shows rows of every page. */
  active: SettingsPageId | null;
  /** Pages that the search found something on. */
  found: ReadonlySet<SettingsPageId> | null;
  onSelect: (page: SettingsPageEntry) => void;
  /** One line to swipe, for a narrow page. */
  compact: boolean;
}

/** The pages of the settings. */
export function SettingsNav({ active, found, onSelect, compact }: SettingsNavProps) {
  const { t } = useTranslation('settings');
  return (
    <PageNav
      label={t('title')}
      value={active}
      compact={compact}
      onSelect={(id) => {
        const page = settingsPages.find((item) => item.id === id);
        if (page) onSelect(page);
      }}
      items={settingsPages.map((page) => ({
        id: page.id as SettingsPageId,
        label: t(`pages.${page.id}`),
        apart: settingsBreaks.has(page.id),
        faint: !!found && !found.has(page.id),
      }))}
    />
  );
}

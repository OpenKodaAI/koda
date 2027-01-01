import { useTranslation } from 'react-i18next';
import type { SettingsSectionId } from '../lib/settings-index';
import { sectionViews } from './section-views';

export interface SettingsSectionViewProps {
  section: SettingsSectionId;
  /** Say which section this is: search results come from all of them. */
  titled?: boolean;
}

/** The groups of one section. On its page the titles of the groups say enough. */
export function SettingsSectionView({ section, titled = false }: SettingsSectionViewProps) {
  const { t } = useTranslation('settings');
  const View = sectionViews[section];
  return (
    <section
      data-section={section}
      aria-label={t(`sections.${section}`)}
      className="flex scroll-mt-6 flex-col gap-9 empty:hidden"
    >
      {titled ? (
        <h2 className="-mb-5 text-lg font-semibold text-fg">{t(`sections.${section}`)}</h2>
      ) : null}
      <View />
    </section>
  );
}

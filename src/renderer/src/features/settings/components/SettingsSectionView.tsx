import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/primitives';
import { fadeUp, useVariants } from '@/design-system/motion';
import type { SettingsSectionId } from '../lib/settings-index';
import { sectionViews } from './section-views';

export interface SettingsSectionViewProps {
  section: SettingsSectionId;
  /** Smaller heading, used in search results. */
  compact?: boolean;
}

/** A section's title and groups. What its name does not say is behind a mark after the title. */
export function SettingsSectionView({ section, compact = false }: SettingsSectionViewProps) {
  const { t } = useTranslation('settings');
  const variants = useVariants(fadeUp);
  const View = sectionViews[section];

  return (
    <motion.section
      key={section}
      variants={variants}
      initial="hidden"
      animate="visible"
      className="flex flex-col gap-6"
      aria-label={t(`sections.${section}`)}
    >
      <header className="flex items-center gap-2">
        <h2
          className={
            compact ? 'text-sm font-medium text-fg' : 'text-xl font-semibold tracking-tight text-fg'
          }
        >
          {t(`sections.${section}`)}
        </h2>
        {compact ? null : (
          <InfoTip side="right">
            {t(`sectionDescriptions.${section}`, { defaultValue: '' })}
          </InfoTip>
        )}
      </header>
      <View />
    </motion.section>
  );
}

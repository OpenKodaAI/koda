import { motion } from 'motion/react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fadeUp, useVariants } from '@/design-system/motion';
import { useScrollToSection } from '@/shared/hooks/use-scroll-to-section';
import { FoldedGroupsContext, LinkedSectionContext } from '../lib/folded-groups';
import { linkedSection, pageOf, type SettingsSectionId } from '../lib/settings-index';
import { RestoreDefaults } from './RestoreDefaults';
import { SettingsSectionView } from './SettingsSectionView';

/**
 * One page of the settings: its sections under each other, then what few people change, as lines
 * that open. A link to a section below the first scrolls to it.
 */
export function SettingsPageView({
  section,
  titled = true,
}: {
  section: SettingsSectionId;
  /** The bar of a narrow window has the name already. */
  titled?: boolean;
}) {
  const { t } = useTranslation('settings');
  const page = pageOf(section);
  const linked = linkedSection(section);
  const variants = useVariants(fadeUp);
  const [folded, setFolded] = useState<HTMLElement | null>(null);
  const root = useRef<HTMLDivElement>(null);

  useScrollToSection(root, linked, page.id);

  return (
    <motion.div
      key={page.id}
      ref={root}
      variants={variants}
      initial="hidden"
      animate="visible"
      className="flex flex-col gap-10"
    >
      {titled ? (
        <h2 className="text-2xl font-semibold tracking-tight text-fg">{t(`pages.${page.id}`)}</h2>
      ) : null}
      <FoldedGroupsContext value={folded}>
        {page.sections.map((id) => (
          <LinkedSectionContext key={id} value={id === linked}>
            <SettingsSectionView section={id} />
          </LinkedSectionContext>
        ))}
      </FoldedGroupsContext>
      <div ref={setFolded} className="flex flex-col empty:hidden" />
      {page.id === 'general' ? <RestoreDefaults /> : null}
    </motion.div>
  );
}

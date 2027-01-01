import { motion } from 'motion/react';
import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fadeUp, useVariants } from '@/design-system/motion';
import { FoldedGroupsContext, LinkedSectionContext } from '../lib/folded-groups';
import { linkedSection, pageOf, type SettingsSectionId } from '../lib/settings-index';
import { RestoreDefaults } from './RestoreDefaults';
import { SettingsSectionView } from './SettingsSectionView';

/** How long a page may still grow under a link that names one of its sections. */
const SETTLE_MS = 1_200;

/**
 * One page of the settings: its sections under each other, then what few people change, as lines
 * that open. A link to a section below the first scrolls to it.
 */
export function SettingsPageView({ section }: { section: SettingsSectionId }) {
  const { t } = useTranslation('settings');
  const page = pageOf(section);
  const linked = linkedSection(section);
  const variants = useVariants(fadeUp);
  const [folded, setFolded] = useState<HTMLElement | null>(null);
  const root = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = root.current;
    const target = linked && element?.querySelector(`[data-section="${linked}"]`);
    if (!element || !target) return;
    // Rows that arrive later push the section down; follow it until the person takes over.
    const settle = () => target.scrollIntoView({ block: 'start' });
    settle();
    const watcher = new ResizeObserver(settle);
    watcher.observe(element);
    const stop = () => watcher.disconnect();
    const timer = window.setTimeout(stop, SETTLE_MS);
    const events = ['wheel', 'pointerdown', 'keydown'] as const;
    events.forEach((name) => window.addEventListener(name, stop, { once: true }));
    return () => {
      stop();
      window.clearTimeout(timer);
      events.forEach((name) => window.removeEventListener(name, stop));
    };
  }, [linked, page]);

  return (
    <motion.div
      key={page.id}
      ref={root}
      variants={variants}
      initial="hidden"
      animate="visible"
      className="flex flex-col gap-10"
    >
      <h2 className="text-2xl font-semibold tracking-tight text-fg">{t(`pages.${page.id}`)}</h2>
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

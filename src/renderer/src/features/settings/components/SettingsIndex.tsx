import {
  Bell,
  Bot,
  ChevronRight,
  Info,
  Lock,
  Monitor,
  Palette,
  Shield,
  SlidersHorizontal,
  Smartphone,
  Keyboard,
  type LucideIcon,
} from 'lucide-react';
import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { conceptIcons } from '@/design-system/icons';
import { fadeUp, useVariants } from '@/design-system/motion';
import { KODA_TARGET } from '@/services';
import { cn } from '@/shared/lib/cn';
import {
  settingsBreaks,
  settingsPages,
  type SettingsPageEntry,
  type SettingsPageId,
} from '../lib/settings-index';

const ICONS: Record<SettingsPageId, LucideIcon> = {
  general: SlidersHorizontal,
  appearance: Palette,
  notifications: Bell,
  shortcuts: Keyboard,
  agents: Bot,
  safety: Shield,
  computer: Monitor,
  providers: conceptIcons.provider,
  integrations: conceptIcons.integration,
  devices: Smartphone,
  privacy: Lock,
  about: Info,
};

/** A phone has no keys to press. */
const pages = settingsPages.filter(({ id }) => KODA_TARGET !== 'pwa' || id !== 'shortcuts');

/** The settings of a narrow window: first the list of pages, then one page at a time. */
export function SettingsIndex({ onSelect }: { onSelect: (page: SettingsPageEntry) => void }) {
  const { t } = useTranslation('settings');
  const variants = useVariants(fadeUp);
  return (
    <motion.nav
      aria-label={t('title')}
      variants={variants}
      initial="hidden"
      animate="visible"
      className="min-h-0 flex-1 overflow-y-auto px-2 pb-8"
    >
      <ul className="flex flex-col">
        {pages.map((page) => {
          const Icon = ICONS[page.id];
          return (
            <li key={page.id} className={cn(settingsBreaks.has(page.id) && 'mt-5')}>
              <button
                type="button"
                onClick={() => onSelect(page)}
                className="flex h-13 w-full items-center gap-4 rounded-2xl px-4 text-left text-base font-medium text-fg outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring active:bg-active"
              >
                <Icon aria-hidden strokeWidth={1.75} className="size-5 text-fg-muted" />
                <span className="min-w-0 flex-1 truncate">{t(`pages.${page.id}`)}</span>
                <ChevronRight aria-hidden strokeWidth={1.75} className="size-4 text-fg-faint" />
              </button>
            </li>
          );
        })}
      </ul>
    </motion.nav>
  );
}

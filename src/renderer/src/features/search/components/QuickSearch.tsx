import { AnimatePresence, motion } from 'motion/react';
import { Dialog as RDialog } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import { duration, ease } from '@/design-system/tokens';
import { lazyPart } from '@/shared/feature';
import { useLayout } from '@/shared/layout';
import { useReducedMotion } from '@/shared/preferences';
import { useRecordRecents } from '../hooks/use-record-recents';
import { useSearchStore } from '../store';

const SearchPalette = lazyPart(() => import('./SearchPalette'), 'SearchPalette');

/**
 * ⌘K quick search. Mounted once by the shell; opened through `useLayout().setSearchOpen(true)`
 * (or `openQuickSearch()`). Centred 640px dialog, 18% from the top, scales in.
 */
export function QuickSearch() {
  const { t } = useTranslation('search');
  const open = useLayout((state) => state.searchOpen);
  const setSearchOpen = useLayout((state) => state.setSearchOpen);
  const reduced = useReducedMotion();
  const session = useSearchStore((state) => state.session);
  useRecordRecents();

  const setOpen = (next: boolean) => {
    setSearchOpen(next);
    if (!next) useSearchStore.getState().reset();
  };

  return (
    <RDialog.Root open={open} onOpenChange={setOpen}>
      <AnimatePresence>
        {open ? (
          <RDialog.Portal forceMount>
            <RDialog.Overlay asChild forceMount>
              <motion.div
                className="fixed inset-0 z-50 bg-scrim"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1, transition: { duration: reduced ? 0 : duration.base } }}
                exit={{ opacity: 0, transition: { duration: reduced ? 0 : duration.fast } }}
              />
            </RDialog.Overlay>
            <RDialog.Content asChild forceMount aria-describedby={undefined}>
              <motion.div
                className="fixed inset-x-0 top-[18vh] z-50 mx-auto flex max-h-[calc(82vh-1rem)] w-[640px] max-w-[calc(100%-2rem)] origin-top flex-col overflow-hidden rounded-xl bg-overlay text-fg shadow-lg outline-none max-md:inset-0 max-md:max-h-none max-md:w-full max-md:max-w-none max-md:rounded-none max-md:bg-canvas max-md:pt-[env(safe-area-inset-top)]"
                initial={{ opacity: 0, scale: reduced ? 1 : 0.96 }}
                animate={{
                  opacity: 1,
                  scale: 1,
                  transition: { duration: reduced ? 0 : duration.base, ease: ease.out },
                }}
                exit={{
                  opacity: 0,
                  scale: reduced ? 1 : 0.98,
                  transition: { duration: reduced ? 0 : duration.fast },
                }}
              >
                <RDialog.Title className="sr-only">{t('title')}</RDialog.Title>
                <SearchPalette key={session} onDone={() => setOpen(false)} />
              </motion.div>
            </RDialog.Content>
          </RDialog.Portal>
        ) : null}
      </AnimatePresence>
    </RDialog.Root>
  );
}

import { PanelRight } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { scaleIn, useVariants } from '@/design-system/motion';
import { IconButton, Tooltip } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { isPanelOpen, useLayout, useRightPanelBadge } from '@/shared/layout';

/** Opens and closes the panel. Closed, it says how many files wait in it. */
export function PanelToggle({ narrow = false }: { narrow?: boolean }) {
  const { t } = useTranslation('sidebar');
  const open = useLayout(isPanelOpen);
  const files = useRightPanelBadge();
  const pop = useVariants(scaleIn);
  const label = t('shell.toggleRightPanel');
  const button = (
    <IconButton
      {...(narrow ? { size: 'lg' } : {})}
      label={label}
      active={open}
      aria-expanded={open}
      aria-description={files > 0 ? t('shell.panelFiles', { count: files }) : undefined}
      className="no-drag"
      onClick={() => useLayout.getState().toggleRightPanel()}
    >
      <PanelRight strokeWidth={1.75} />
    </IconButton>
  );
  return (
    <span className="relative inline-flex">
      {narrow ? (
        button
      ) : (
        <Tooltip content={label} kbd={['mod', '.']} side="bottom">
          {button}
        </Tooltip>
      )}
      <AnimatePresence>
        {files > 0 && !open ? (
          <motion.span
            aria-hidden
            variants={pop}
            initial="hidden"
            animate="visible"
            exit="exit"
            className={cn(
              'pointer-events-none absolute flex h-4 min-w-4 items-center justify-center rounded-full bg-fg px-1 text-2xs font-medium text-canvas tabular',
              narrow ? 'top-1 right-1' : '-top-0.5 -right-0.5',
            )}
          >
            {files > 99 ? '99+' : files}
          </motion.span>
        ) : null}
      </AnimatePresence>
    </span>
  );
}

import { ArrowDown } from 'lucide-react';
import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { Presence, fadeUp, useVariants } from '@/design-system/motion';

export interface JumpToLatestProps {
  visible: boolean;
  onClick: () => void;
}

/** Pill above the composer, and above what floats over it, when new content arrived while you were scrolled up. */
export function JumpToLatest({ visible, onClick }: JumpToLatestProps) {
  const { t } = useTranslation('chat');
  const variants = useVariants(fadeUp);
  return (
    <Presence>
      {visible ? (
        <motion.div
          key="jump"
          variants={variants}
          initial="hidden"
          animate="visible"
          exit="exit"
          className="pointer-events-none absolute inset-x-0 bottom-[calc(var(--dock-cover,0px)+0.75rem)] z-10 flex justify-center"
        >
          <button
            type="button"
            onClick={onClick}
            className="pointer-events-auto flex h-control-lg items-center gap-1.5 rounded-full bg-overlay px-3 text-sm font-medium text-fg shadow-md transition-transform duration-(--duration-fast) hover:bg-raised active:scale-[0.97]"
          >
            <ArrowDown strokeWidth={1.75} className="size-3.5" />
            {t('transcript.jumpToLatest')}
          </button>
        </motion.div>
      ) : null}
    </Presence>
  );
}

import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { Tooltip } from '@/design-system/primitives';
import { spring } from '@/design-system/tokens';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';
import { useDestinationName, useDestinations } from '../hooks/use-destinations';
import { isUnder, useSidebarNav } from '../hooks/use-sidebar-nav';

/**
 * The places of the workspace as one pill: every place is a glyph, and the one you are in opens
 * into its name. A dot says that something waits there; the name says how much.
 */
export function Navigation({ className }: { className?: string }) {
  const { t } = useTranslation('sidebar');
  const reduced = useReducedMotion();
  const { go, pathname } = useSidebarNav();
  const destinations = useDestinations();
  const nameOf = useDestinationName();

  return (
    <nav
      aria-label={t('label')}
      className={cn('flex shrink-0 items-center gap-0.5 rounded-full bg-control p-1', className)}
    >
      {destinations.map((destination) => {
        const { id, path, icon: Icon, count, tone } = destination;
        const active = isUnder(pathname, path) && !pathname.startsWith('/agents/new');
        return (
          <Tooltip key={id} content={nameOf(destination)} side="top">
            <button
              type="button"
              aria-label={nameOf(destination)}
              aria-current={active ? 'page' : undefined}
              onClick={(event) => go(path, event)}
              onAuxClick={(event) => event.button === 1 && go(path, event)}
              className={cn(
                'relative flex h-8 min-w-9 items-center justify-center rounded-full px-2.5 text-sm font-medium outline-none',
                'transition-[background-color,color,transform] duration-(--duration-base) ease-press active:scale-[0.96]',
                'focus-visible:ring-2 focus-visible:ring-ring',
                active ? 'bg-thumb text-fg' : 'text-fg-muted hover:bg-control-hover hover:text-fg',
              )}
            >
              <span className="relative flex">
                <Icon strokeWidth={1.75} className="size-4 shrink-0" />
                {count ? (
                  <span
                    aria-hidden
                    className={cn(
                      'absolute -top-0.5 -right-1 size-1.5 rounded-full',
                      tone === 'warning' ? 'bg-warning-mark' : 'bg-ai',
                    )}
                  />
                ) : null}
              </span>
              <motion.span
                aria-hidden
                initial={false}
                animate={{ width: active ? 'auto' : 0, opacity: active ? 1 : 0 }}
                transition={reduced ? { duration: 0 } : spring.compact}
                className="overflow-hidden whitespace-nowrap"
              >
                <span className="pl-2">{t(`destinations.${id}`)}</span>
              </motion.span>
            </button>
          </Tooltip>
        );
      })}
    </nav>
  );
}

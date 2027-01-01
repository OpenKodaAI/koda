import { ChevronRight } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { isGroupVisible, useSettingsSearch } from '../lib/search-context';

export interface SettingGroupProps {
  /** Group id from the settings index; the title is `groups.<id>`. */
  id: string;
  /** Its rows say it all: the title is kept for a screen reader only. */
  untitled?: boolean;
  /** Optional explanation, behind a mark after the title. */
  description?: ReactNode;
  /** A button at the end of the title line (e.g. "Add profile"). */
  action?: ReactNode;
  /** Limits and timings that few people change: folded to its title until it is asked for. */
  advanced?: boolean;
  /** Danger zone styling. */
  tone?: 'default' | 'danger';
  children: ReactNode;
  className?: string;
}

/** Titled card of setting rows, separated by hairlines. Hidden when search matches none of them. */
export function SettingGroup({
  id,
  untitled = false,
  description,
  action,
  tone = 'default',
  advanced = false,
  children,
  className,
}: SettingGroupProps) {
  const { t } = useTranslation('settings');
  const search = useSettingsSearch();
  const [open, setOpen] = useState(!advanced);
  if (!isGroupVisible(search, id)) return null;
  // A search shows what it found, folded or not.
  const shown = open || search.matches !== null;

  return (
    <section
      className={cn('flex flex-col gap-2', className)}
      aria-labelledby={`settings-group-${id}`}
    >
      <div className={untitled ? 'sr-only' : 'flex min-h-6 items-center gap-3 px-1'}>
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <h3
            id={`settings-group-${id}`}
            className={cn('text-xs font-medium text-fg-muted', tone === 'danger' && 'text-danger')}
          >
            {advanced ? (
              <button
                type="button"
                aria-expanded={shown}
                onClick={() => setOpen(!open)}
                className="-ml-1 flex items-center gap-1 rounded-sm px-1 py-0.5 hover:text-fg"
              >
                <ChevronRight
                  aria-hidden
                  strokeWidth={1.75}
                  className={cn(
                    'size-3.5 transition-transform duration-(--duration-fast)',
                    shown && 'rotate-90',
                  )}
                />
                {t(`groups.${id}`)}
              </button>
            ) : (
              t(`groups.${id}`)
            )}
          </h3>
          {shown ? <InfoTip>{description}</InfoTip> : null}
        </div>
        {action && shown ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
      </div>
      {shown ? (
        <div
          className={cn(
            'flex flex-col rounded-lg border border-line bg-surface px-4 [&>*+*]:border-t [&>*+*]:border-line',
            tone === 'danger' && 'border-danger-line',
          )}
        >
          {children}
        </div>
      ) : null}
    </section>
  );
}

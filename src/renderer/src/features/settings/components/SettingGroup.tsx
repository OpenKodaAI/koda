import { ChevronRight } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Collapse } from '@/design-system/motion';
import { InfoTip } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { useFoldedGroups, useLinkedSection } from '../lib/folded-groups';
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
  /** Something in a folded group needs a person: it starts open. */
  attention?: boolean;
  /** Danger zone styling. */
  tone?: 'default' | 'danger';
  children: ReactNode;
  className?: string;
}

/**
 * Setting rows under a quiet title, straight on the page. Hidden when search matches none of them.
 * A folded group is one line that opens, at the end of its page.
 */
export function SettingGroup({
  id,
  untitled = false,
  description,
  action,
  tone = 'default',
  advanced = false,
  attention = false,
  children,
  className,
}: SettingGroupProps) {
  const { t } = useTranslation('settings');
  const search = useSettingsSearch();
  const place = useFoldedGroups();
  const linked = useLinkedSection();
  const [choice, setOpen] = useState<boolean>();
  // A link to the section asks for what is in it, so its groups are open and stay where they are.
  const open = choice ?? (!advanced || attention || linked);
  if (!isGroupVisible(search, id)) return null;
  // A search shows what it found, folded or not.
  const shown = open || search.matches !== null;
  const foldable = advanced && search.matches === null;
  const title = t(`groups.${id}`);

  const group = (
    <section
      className={cn('flex flex-col', !foldable && 'gap-1.5', className)}
      data-tip-host
      aria-labelledby={`settings-group-${id}`}
    >
      <div className={untitled ? 'sr-only' : 'group/tip flex min-h-7 items-center gap-3'}>
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <h3
            id={`settings-group-${id}`}
            className={cn(
              foldable ? 'min-w-0 flex-1' : 'text-sm text-fg-muted',
              tone === 'danger' && 'text-danger',
            )}
          >
            {foldable ? (
              <button
                type="button"
                aria-expanded={shown}
                onClick={() => setOpen(!open)}
                className="group/fold flex min-h-11 w-full items-center gap-2 rounded-sm text-left text-base text-fg"
              >
                <span className="min-w-0 flex-1 truncate">{title}</span>
                <ChevronRight
                  aria-hidden
                  strokeWidth={1.75}
                  className={cn(
                    'size-4 text-fg-muted transition-transform duration-(--duration-fast) group-hover/fold:text-fg',
                    shown && 'rotate-90',
                  )}
                />
              </button>
            ) : (
              title
            )}
          </h3>
          {shown ? <InfoTip>{description}</InfoTip> : null}
        </div>
        {action && shown ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
      </div>
      {foldable ? (
        <Collapse open={shown}>
          <div className="flex flex-col pb-5 pl-4">{children}</div>
        </Collapse>
      ) : (
        <div className="flex flex-col">{children}</div>
      )}
    </section>
  );
  if (!foldable || linked || place === undefined) return group;
  return place ? createPortal(group, place) : null;
}

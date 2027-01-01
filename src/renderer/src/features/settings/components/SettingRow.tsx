import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { inSightRows } from '../lib/in-sight';
import { isRowVisible, useSettingsSearch } from '../lib/search-context';
import { Highlight } from './Highlight';
import { SavedTick } from './SavedTick';

export interface SettingRowProps {
  /** Row id from the settings index; texts are `rows.<id>.label` / `.description`. */
  id: string;
  /** A sign before the label, in a group where every row has one. */
  icon?: LucideIcon;
  /** The control on the right. */
  children?: ReactNode;
  /** Content under the label (previews, extra details), full width. */
  below?: ReactNode;
  /** What the reader must see: a state, a cost or a risk. Takes the place of the translated text. */
  description?: ReactNode;
  /** The value itself, in one quiet line under the label (a path, a count). */
  detail?: ReactNode;
  /** The title of the group already names this row, which has only `below`: no label is drawn. */
  bare?: boolean;
  /** Id of the control, so the label targets it. */
  htmlFor?: string;
  className?: string;
}

/**
 * Label on the left, control on the right (stacked when narrow), min 44px. The description sits
 * behind the mark after the label, unless `inSightRows` has the row; a search shows it, because it may
 * hold the words that matched.
 */
export function SettingRow({
  id,
  icon: Icon,
  children,
  below,
  description,
  detail,
  bare = false,
  htmlFor,
  className,
}: SettingRowProps) {
  const { t } = useTranslation('settings');
  const search = useSettingsSearch();
  if (!isRowVisible(search, id)) return null;
  const label = t(`rows.${id}.label`);
  const shown = inSightRows.has(id) || search.matches !== null;
  const text = t(`rows.${id}.description`, { defaultValue: '' });

  if (bare && search.matches === null)
    return (
      <div className={cn('@container py-2', className)} data-setting={id}>
        {below}
      </div>
    );

  return (
    <div
      className={cn('group/tip @container flex flex-col gap-3 py-1.5', className)}
      data-setting={id}
      data-tip-host
    >
      {/* In a narrow column a switch stays beside its label; a wider control goes under it. */}
      <div className="flex min-h-control-md flex-wrap items-center gap-x-4 gap-y-2 @md:flex-nowrap @md:gap-x-6">
        <div className="flex min-w-0 flex-1 basis-44 flex-col gap-0.5">
          <div className="flex items-center gap-2">
            {Icon ? (
              <Icon aria-hidden strokeWidth={1.75} className="mr-1 size-4 shrink-0 text-fg-muted" />
            ) : null}
            {htmlFor ? (
              <label htmlFor={htmlFor} className="text-base text-fg">
                <Highlight text={label} query={search.query} />
              </label>
            ) : (
              <span className="text-base text-fg">
                <Highlight text={label} query={search.query} />
              </span>
            )}
            {!description && !shown ? <InfoTip>{text}</InfoTip> : null}
            <SavedTick rowId={id} />
          </div>
          {description ??
            (text && shown ? (
              <p className="text-sm text-fg-muted">
                <Highlight text={text} query={search.query} />
              </p>
            ) : null)}
          {detail ? <div className="min-w-0 text-sm text-fg-muted">{detail}</div> : null}
        </div>
        {children ? (
          <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">{children}</div>
        ) : null}
      </div>
      {below}
    </div>
  );
}

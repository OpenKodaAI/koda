import { ChevronsDownUp, ChevronsUpDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { parseHunkHeader } from '../lib/diff-model';

export interface HunkSeparatorProps {
  header: string;
  /** Unchanged lines between the previous hunk and this one. */
  hidden: number;
  collapsed: boolean;
  onToggle: () => void;
}

/** Quiet row between hunks: the `@@` range, the enclosing scope and an expand/collapse affordance. */
export function HunkSeparator({ header, hidden, collapsed, onToggle }: HunkSeparatorProps) {
  const { t } = useTranslation('code');
  const { context } = parseHunkHeader(header);
  const range = header.replace(/ @@.*$/, ' @@');
  return (
    <div className="col-span-full flex h-7 items-center gap-2 border-y border-line bg-inset/60 pr-3 pl-2 font-mono text-xs text-fg-muted">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={!collapsed}
        aria-label={collapsed ? t('diff.expandHunk') : t('diff.collapseHunk')}
        className="flex size-5 items-center justify-center rounded-xs text-fg-muted hover:bg-hover hover:text-fg"
      >
        {collapsed ? (
          <ChevronsUpDown strokeWidth={1.75} className="size-3.5" />
        ) : (
          <ChevronsDownUp strokeWidth={1.75} className="size-3.5" />
        )}
      </button>
      <span className="text-info">{range}</span>
      {context ? <span className="truncate text-fg-secondary">{context}</span> : null}
      {hidden > 0 ? (
        <span className="ml-auto shrink-0 font-sans text-2xs text-fg-muted">
          {t('diff.hiddenLines', { count: hidden })}
        </span>
      ) : null}
    </div>
  );
}

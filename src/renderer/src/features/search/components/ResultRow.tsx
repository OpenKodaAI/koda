import { Command } from 'cmdk';
import { useDates } from '@/shared/preferences';
import { Kbd } from '@/design-system/primitives';
import type { MatchRange } from '@/services';
import type { SearchItem } from '../lib/results';
import { HighlightedText } from './HighlightedText';
import { ResultLeading } from './ResultLeading';
import { clockNow } from '@/shared/live';

export interface ResultRowProps {
  /** Unique cmdk value. */
  value: string;
  item: SearchItem;
  ranges?: MatchRange[];
  onPick: (item: SearchItem) => void;
}

/** 40px result: leading visual, highlighted title, muted subtitle and right-aligned meta. */
export function ResultRow({ value, item, ranges = [], onPick }: ResultRowProps) {
  const dates = useDates();
  const meta = item.meta;
  return (
    <Command.Item
      value={value}
      onSelect={() => onPick(item)}
      className="relative flex h-10 animate-fade-in cursor-default items-center gap-3 rounded-md px-3 text-sm outline-none select-none before:absolute before:inset-y-2.5 before:left-0 before:w-0.5 before:rounded-full before:bg-transparent before:transition-colors data-[selected=true]:bg-hover data-[selected=true]:before:bg-accent"
    >
      <ResultLeading leading={item.leading} />
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className="max-w-[70%] shrink-0 truncate">
          <HighlightedText text={item.title} ranges={ranges} />
        </span>
        {item.subtitle ? (
          <span className="min-w-0 truncate text-xs text-fg-muted">
            {item.subtitleRanges?.length ? (
              <HighlightedText text={item.subtitle} ranges={item.subtitleRanges} />
            ) : (
              item.subtitle
            )}
          </span>
        ) : null}
      </span>
      {meta?.kind === 'shortcut' ? (
        <Kbd keys={meta.keys} />
      ) : meta?.kind === 'time' ? (
        <span className="shrink-0 text-xs text-fg-muted tabular">
          {dates.relative(meta.at, clockNow())}
        </span>
      ) : meta?.kind === 'text' ? (
        <span className="shrink-0 text-xs text-fg-muted tabular">{meta.text}</span>
      ) : null}
    </Command.Item>
  );
}

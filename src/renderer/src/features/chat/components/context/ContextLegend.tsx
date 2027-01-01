import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BrandIcon } from '@/design-system/brands';
import type { DeferredContext } from '@/domain';
import {
  formatPercentShare,
  formatTokenCount,
  type ContextRow,
  type ContextSegmentId,
  type ContextSummary,
} from '../../lib/context-usage';
import { contextColors, hatchStyle } from './context-colors';
import { ContextLegendRow, legendGrid } from './ContextLegendRow';

/** Heaviest parts listed when a category is expanded. */
const ITEM_LIMIT = 5;

export interface ContextLegendProps {
  summary: ContextSummary;
  deferred?: DeferredContext[];
  activeId: ContextSegmentId | null;
  onActiveChange: (id: ContextSegmentId | null) => void;
  /** Shows only this many categories until "Show more" is pressed. */
  maxRows?: number;
}

/** The breakdown as real data: categories, then reserve and free space, then on-demand definitions. */
export function ContextLegend({
  summary,
  deferred,
  activeId,
  onActiveChange,
  maxRows,
}: ContextLegendProps) {
  const { t, i18n } = useTranslation('chat');
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [showAll, setShowAll] = useState(false);
  const folds = maxRows !== undefined && summary.rows.length > maxRows + 1;
  const rows = folds && !showAll ? summary.rows.slice(0, maxRows) : summary.rows;
  const tokens = (value: number) => formatTokenCount(value, i18n.language);
  const share = (value: number) => formatPercentShare(value, i18n.language);
  const hover = (id: ContextSegmentId) => (on: boolean) => onActiveChange(on ? id : null);
  const toggle = (id: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const items = (row: ContextRow) => {
    const shown = row.items.slice(0, ITEM_LIMIT);
    const rest = (row.count ?? row.items.length) - shown.length;
    const restTokens = row.tokens - shown.reduce((sum, item) => sum + item.tokens, 0);
    return (
      <ul className="mb-1 flex flex-col">
        {shown.map((item) => (
          <li key={item.name} className={`${legendGrid} h-6 pl-4.5 text-xs`}>
            <span className="flex min-w-0 items-center gap-1.5 text-fg-muted">
              {item.brand ? (
                <BrandIcon brand={item.brand} size={14} label={null} className="shrink-0" />
              ) : null}
              <span className="truncate">{item.name}</span>
            </span>
            <span className="text-right font-mono text-fg-muted tabular">
              {tokens(item.tokens)}
            </span>
            <span className="text-right font-mono text-fg-muted tabular">
              {share((item.tokens / summary.limit) * 100)}
            </span>
          </li>
        ))}
        {rest > 0 && restTokens > 0 ? (
          <li className="flex h-6 items-center pl-4.5 text-xs text-fg-muted">
            {t('context.more', { count: rest, tokens: tokens(restTokens) })}
          </li>
        ) : null}
      </ul>
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <ul aria-label={t('context.breakdown')} className="flex flex-col">
        {rows.map((row) => {
          const expandable = row.items.length > 0;
          return (
            <ContextLegendRow
              key={row.id}
              name={t(`context.categories.${row.id}`)}
              tokens={tokens(row.tokens)}
              percent={share(row.percent)}
              swatch={{ color: contextColors[row.id] }}
              active={activeId === row.id}
              onHoverChange={hover(row.id)}
              expanded={expandable ? open.has(row.id) : undefined}
              onToggle={expandable ? () => toggle(row.id) : undefined}
            >
              {items(row)}
            </ContextLegendRow>
          );
        })}
        {folds ? (
          <li>
            <button
              type="button"
              aria-expanded={showAll}
              onClick={() => setShowAll((value) => !value)}
              className="-mx-1 h-6 rounded-sm px-1 text-xs text-fg-muted transition-colors duration-(--duration-fast) hover:text-fg-secondary"
            >
              {showAll ? t('common:actions.showLess') : t('common:actions.showMore')}
            </button>
          </li>
        ) : null}
      </ul>
      <ul className="flex flex-col">
        {summary.buffer > 0 ? (
          <ContextLegendRow
            name={t('context.buffer')}
            tokens={tokens(summary.buffer)}
            percent={share(summary.bufferPercent)}
            swatch={{ className: 'bg-track text-fg-muted', style: hatchStyle }}
            muted
            active={activeId === 'buffer'}
            onHoverChange={hover('buffer')}
          />
        ) : null}
        <ContextLegendRow
          name={t('context.free')}
          tokens={tokens(summary.free)}
          percent={share(summary.freePercent)}
          swatch={{ className: 'bg-track' }}
          muted
          active={activeId === 'free'}
          onHoverChange={hover('free')}
        />
      </ul>
      {deferred && deferred.length > 0 ? (
        <div className="flex flex-col">
          <p className="pb-0.5 text-xs text-fg-muted">{t('context.onDemand')}</p>
          <ul className="flex flex-col">
            {deferred.map((entry) => (
              <ContextLegendRow
                key={entry.id}
                name={t('context.deferred', {
                  name: t(`context.categories.${entry.id}`),
                  count: entry.count,
                })}
                tokens={tokens(entry.tokens)}
                percent="—"
                swatch={{ className: 'ring-1 ring-inset ring-line-strong' }}
                muted
              />
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

import { TriangleAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AutoCompactSetting, ContextUsage } from '@/domain';
import { cn } from '@/shared/lib/cn';
import {
  formatPercentShare,
  formatTokenCount,
  isCategoryId,
  summarizeContext,
  type ContextSegment,
  type ContextSegmentId,
  type ContextState,
} from '../../lib/context-usage';
import { ContextBar } from './ContextBar';
import { ContextControls } from './ContextControls';
import { ContextLegend } from './ContextLegend';

const stateText: Record<ContextState, string> = {
  normal: 'text-fg',
  warning: 'text-warning',
  critical: 'text-danger',
};

export interface ContextUsagePanelProps {
  usage: ContextUsage;
  /** Shows the "Context" title above the figures (off when the host already has a heading). */
  heading?: boolean;
  /** `summary` folds the list after four categories and leaves out on-demand definitions. */
  variant?: 'full' | 'summary';
  /** Each callback adds its control; without any, the panel is read-only. */
  onAutoCompactChange?: (value: AutoCompactSetting) => void;
  onCompact?: () => void;
  canCompact?: boolean;
  pendingCompaction?: boolean;
  onClear?: () => void;
  className?: string;
}

/**
 * What fills an agent's context window: the share used, one segmented bar, the breakdown by
 * category (expandable to the heaviest parts), reserve and free space, and the compaction controls.
 */
export function ContextUsagePanel({
  usage,
  heading = true,
  variant = 'full',
  onAutoCompactChange,
  onCompact,
  canCompact,
  pendingCompaction,
  onClear,
  className,
}: ContextUsagePanelProps) {
  const { t, i18n } = useTranslation('chat');
  const [activeId, setActiveId] = useState<ContextSegmentId | null>(null);
  const summary = useMemo(() => summarizeContext(usage), [usage]);
  const tokens = (value: number) => formatTokenCount(value, i18n.language);
  const share = (value: number) => formatPercentShare(value, i18n.language);

  const segmentName = (id: ContextSegmentId) =>
    isCategoryId(id)
      ? t(`context.categories.${id}`)
      : t(id === 'buffer' ? 'context.buffer' : 'context.free');
  const segmentPercent = (segment: ContextSegment) =>
    segment.id === 'buffer'
      ? summary.bufferPercent
      : segment.id === 'free'
        ? summary.freePercent
        : (summary.rows.find((row) => row.id === segment.id)?.percent ?? 0);
  const describe = (segment: ContextSegment) =>
    t('context.segment', {
      name: segmentName(segment.id),
      tokens: tokens(segment.tokens),
      percent: share(segmentPercent(segment)),
    });
  const label = t('context.summary', {
    percent: `${summary.usedPercent}%`,
    used: tokens(summary.used),
    limit: tokens(summary.limit),
    parts: summary.segments
      .map((segment) =>
        t('context.part', {
          name: segmentName(segment.id),
          percent: share(segmentPercent(segment)),
        }),
      )
      .join(', '),
  });

  const off = summary.compactAt === null;
  const due = summary.compactAt !== null && summary.used >= summary.compactAt;
  const notice =
    (pendingCompaction ?? due)
      ? t('context.notice.due')
      : summary.state === 'normal'
        ? null
        : t(`context.notice.${summary.state}${off ? 'Off' : ''}`, {
            tokens: tokens((summary.compactAt ?? summary.limit) - summary.used),
          });
  const hasBreakdown = summary.rows.length > 0 || summary.used === 0;

  return (
    <div className={cn('flex flex-col gap-4', className)}>
      <div className="flex flex-col gap-2.5">
        {heading ? <h3 className="text-sm font-medium text-fg">{t('context.title')}</h3> : null}
        <div className="flex items-baseline justify-between gap-3">
          <p className="flex items-baseline gap-1.5">
            <span className={cn('text-xl font-semibold tabular', stateText[summary.state])}>
              {summary.usedPercent}%
            </span>
            <span className="text-sm text-fg-muted">{t('context.used')}</span>
          </p>
          <span className="font-mono text-xs text-fg-muted tabular">
            {t('context.ofLimit', { used: tokens(summary.used), limit: tokens(summary.limit) })}
          </span>
        </div>
        {hasBreakdown ? (
          <ContextBar
            segments={summary.segments}
            label={label}
            describe={describe}
            activeId={activeId}
            onActiveChange={setActiveId}
          />
        ) : null}
        {notice ? (
          <p
            className={cn(
              'flex items-start gap-1.5 text-xs',
              summary.state === 'critical' ? 'text-danger' : 'text-warning',
            )}
          >
            <TriangleAlert strokeWidth={1.75} aria-hidden className="mt-px size-3.5 shrink-0" />
            {notice}
          </p>
        ) : null}
      </div>
      {hasBreakdown ? (
        <ContextLegend
          summary={summary}
          deferred={variant === 'full' ? usage.deferred : undefined}
          maxRows={variant === 'summary' ? 4 : undefined}
          activeId={activeId}
          onActiveChange={setActiveId}
        />
      ) : null}
      {onAutoCompactChange || onCompact || onClear ? (
        <div className="border-t border-line pt-3">
          <ContextControls
            usage={usage}
            onAutoCompactChange={onAutoCompactChange}
            onCompact={onCompact}
            onClear={onClear}
            canCompact={canCompact}
          />
        </div>
      ) : null}
    </div>
  );
}

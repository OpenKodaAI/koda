import { useTranslation } from 'react-i18next';
import { ProviderIcon } from '@/design-system/brands';
import { AnimatedNumber, Meter } from '@/design-system/primitives';
import { useUsageLabel } from '@/features/providers';
import { formatDuration, formatPercent } from '@/shared/lib/format';
import { cn } from '@/shared/lib/cn';
import { usePreferences, useDates } from '@/shared/preferences';
import type { UsageLevel } from '../lib/overflow';
import {
  CRITICAL_AT,
  displayRatio,
  knownLimits,
  observedAt,
  secondsLeft,
  usageTone,
  WARN_AT,
  type UsageLimits,
} from '../lib/usage';
import { Hidden, StatusItem } from './StatusItem';
import { UsagePopover } from './UsagePopover';

export interface UsageChipProps {
  limits: UsageLimits;
  now: number;
  level: UsageLevel;
  measure?: boolean;
}

const percent = (value: number) => `${Math.round(value)}%`;
/** Only the number takes the tone; the chip itself stays neutral. */
const toneText = {
  neutral: undefined,
  warning: 'font-medium text-fg',
  danger: 'font-medium text-danger',
} as const;

/** Whole minutes: the bar never counts seconds. */
export function resetText(window: { resetsAt: string | null }, now: number): string | null {
  const left = secondsLeft(window, now);
  return left === null ? null : formatDuration(left - (left % 60));
}

/**
 * `[logo] [mini bar] 83% 4d 6h` for one provider: only its tightest window, so several providers
 * fit without a wall of numbers. A provider that reports nothing shows "?", never 0%.
 */
export function UsageChip({ limits, now, level, measure }: UsageChipProps) {
  const { t } = useTranslation('statusbar');
  const dates = useDates();
  const usageLabel = useUsageLabel();
  const mode = usePreferences((state) => state.usageDisplay);
  const compact = usePreferences((state) => state.statusBarDetail === 'compact');
  const known = knownLimits(limits);
  const tightest = known[0];
  const tone = usageTone(tightest?.used ?? 0);
  const reset = tightest && level !== 'no-label' && !compact ? resetText(tightest, now) : null;
  const readAt = observedAt(limits);
  const description = tightest
    ? [
        ...known.map((w) => `${usageLabel(w)} ${formatPercent(displayRatio(w.used, mode))}`),
        ...(limits.state === 'stale' && readAt
          ? [t('usage.asOf', { time: dates.moment(readAt, now) })]
          : []),
      ].join(', ')
    : t('usage.unknown');

  return (
    <StatusItem
      measure={measure}
      tone={tone}
      description={description}
      popover={<UsagePopover limits={limits} now={now} />}
    >
      <ProviderIcon brand={limits.brand} size={14} label={null} />
      {measure ? null : (
        <Hidden space="after">{t('usage.chip', { provider: limits.name })}:</Hidden>
      )}
      {level === 'full' && tightest ? (
        <Meter
          value={tightest.used}
          warnAt={WARN_AT}
          criticalAt={CRITICAL_AT}
          className="w-6 bg-line-strong"
        />
      ) : null}
      {tightest ? (
        <span className="flex items-center gap-1 tabular">
          {measure ? (
            <span className={cn('tabular', toneText[tone])}>
              {formatPercent(displayRatio(tightest.used, mode))}
            </span>
          ) : (
            <AnimatedNumber
              value={displayRatio(tightest.used, mode) * 100}
              format={percent}
              className={toneText[tone]}
            />
          )}{' '}
          {reset ? <span>{reset}</span> : null}
        </span>
      ) : (
        <span>?</span>
      )}
    </StatusItem>
  );
}

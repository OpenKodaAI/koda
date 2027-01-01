import { useTranslation } from 'react-i18next';
import { ProviderIcon } from '@/design-system/brands';
import { Meter } from '@/design-system/primitives';
import { useUsageLabel } from '@/features/providers';
import { formatPercent } from '@/shared/lib/format';
import { usePreferences } from '@/shared/preferences';
import {
  CRITICAL_AT,
  displayRatio,
  knownLimits,
  usageTone,
  WARN_AT,
  worstTone,
  type UsageLimits,
} from '../lib/usage';
import { PopoverSection } from './PopoverSection';
import { Hidden, StatusItem } from './StatusItem';
import { resetText } from './UsageChip';

export interface UsageOverflowProps {
  usage: UsageLimits[];
  now: number;
  measure?: boolean;
}

/** "+N" chip collecting providers that no longer fit, with a compact list in its popover. */
export function UsageOverflow({ usage, now, measure }: UsageOverflowProps) {
  const { t } = useTranslation('statusbar');
  const usageLabel = useUsageLabel();
  const mode = usePreferences((state) => state.usageDisplay);
  const tone = worstTone(usage.map((limits) => usageTone(knownLimits(limits)[0]?.used ?? 0)));

  return (
    <StatusItem
      measure={measure}
      tone={tone}
      popover={
        <PopoverSection
          title={t('usage.more', { count: usage.length })}
          className="flex flex-col gap-3"
        >
          {usage.map((limits) => {
            const window = knownLimits(limits)[0];
            const value = window
              ? [formatPercent(displayRatio(window.used, mode)), resetText(window, now)]
                  .filter(Boolean)
                  .join(' · ')
              : t('usage.unknownShort');
            return (
              <div key={limits.providerId} className="flex flex-col gap-1.5">
                <div className="flex items-center gap-2 text-xs">
                  <ProviderIcon brand={limits.brand} size={14} label={null} />
                  <span className="font-medium text-fg">{limits.name}</span>
                  {window ? <span className="text-fg-muted">{usageLabel(window)}</span> : null}
                  <span className="ml-auto text-fg-secondary tabular">{value}</span>
                </div>
                {window ? (
                  <Meter value={window.used} warnAt={WARN_AT} criticalAt={CRITICAL_AT} />
                ) : null}
              </div>
            );
          })}
        </PopoverSection>
      }
    >
      <span className="flex -space-x-1">
        {usage.slice(0, 2).map((limits) => (
          <ProviderIcon key={limits.providerId} brand={limits.brand} size={14} label={null} />
        ))}
      </span>
      <span className="tabular">+{usage.length}</span>
      {measure ? null : (
        <Hidden space="before">{t('usage.moreSuffix', { count: usage.length })}</Hidden>
      )}
    </StatusItem>
  );
}

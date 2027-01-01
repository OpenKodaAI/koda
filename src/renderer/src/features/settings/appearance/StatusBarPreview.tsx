import { CircleDot, Wallet } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Meter } from '@/design-system/primitives';
import { formatCost, formatPercent, formatTokens } from '@/shared/lib/format';
import { usePreferences } from '@/shared/preferences';

/**
 * A mini status bar that follows the "Usage shown as" and "Status bar detail" settings live.
 * Compact only drops the reset time after the usage figure, as the real bar does.
 */
export function StatusBarPreview() {
  const { t, i18n } = useTranslation('settings');
  const detail = usePreferences((s) => s.statusBarDetail);
  const display = usePreferences((s) => s.usageDisplay);
  const used = 0.42;
  const usage =
    display === 'used'
      ? t('preview.used', { value: formatPercent(used) })
      : t('preview.left', { value: formatPercent(1 - used) });

  return (
    <div
      aria-hidden
      className="flex h-7 items-center gap-3 overflow-x-auto rounded-md border border-line bg-frame px-2.5 text-xs whitespace-nowrap text-fg-muted"
    >
      <span className="flex items-center gap-1.5">
        <CircleDot strokeWidth={1.75} className="size-3 text-warning" />
        {t('preview.running', { count: 3 })}
      </span>
      <span className="ml-auto flex items-center gap-1.5 tabular">
        <Wallet strokeWidth={1.75} className="size-3" />
        {formatTokens(1_240_000, i18n.language)} · {formatCost(14.2, i18n.language)}
      </span>
      <span className="flex items-center gap-1.5 tabular">
        <span className="w-10">
          <Meter value={display === 'used' ? used : 1 - used} />
        </span>
        {usage}
        {detail === 'detailed' ? <span>· {t('preview.resets', { time: '4d 6h' })}</span> : null}
      </span>
    </div>
  );
}

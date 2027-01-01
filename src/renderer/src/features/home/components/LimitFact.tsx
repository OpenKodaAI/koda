import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ProviderIcon } from '@/design-system/brands';
import { RingProgress, Tooltip } from '@/design-system/primitives';
import { formatDuration, formatPercent } from '@/shared/lib/format';
import { usePreferences } from '@/shared/preferences';
import { useUsageLabel } from '@/features/providers';
import type { TightestLimit } from '../lib/summary';
import { factLink } from '../lib/styles';

export interface LimitFactProps {
  limit: TightestLimit;
}

/** The plan closest to its limit: a ring around the provider's logo, and the share beside it. */
export function LimitFact({ limit }: LimitFactProps) {
  const { t } = useTranslation('home');
  const usageLabel = useUsageLabel();
  const display = usePreferences((state) => state.usageDisplay);
  const { provider, window } = limit;
  const used = Math.min(1, Math.max(0, window.used));
  const value = t(display === 'used' ? 'cost.used' : 'cost.remaining', {
    value: formatPercent(display === 'used' ? used : 1 - used),
  });
  const resets = t('cost.resets', {
    time: formatDuration(window.resetsInSeconds - (window.resetsInSeconds % 60)),
  });

  return (
    <Tooltip content={`${provider.name} · ${usageLabel(window)} · ${resets}`} side="bottom">
      <Link to="/providers" className={factLink}>
        <RingProgress value={used} size={26} strokeWidth={2.5}>
          <ProviderIcon brand={provider.brand} size={12} label={null} />
        </RingProgress>
        <span className="sr-only">{provider.name} </span>
        {value}
      </Link>
    </Tooltip>
  );
}

import { ArrowLeftRight, RefreshCw, Settings2, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { ProviderIcon } from '@/design-system/brands';
import { Badge, Button, IconButton, PopoverClose, Tooltip } from '@/design-system/primitives';
import { useCommand } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { cn } from '@/shared/lib/cn';
import { usePreferences, useDates } from '@/shared/preferences';
import { knownLimits, observedAt, usageTone, type UsageLimits } from '../lib/usage';
import { PopoverSection } from './PopoverSection';
import { UsageWindowRow } from './UsageWindowRow';

export interface UsagePopoverProps {
  limits: UsageLimits;
  now: number;
}

/** Provider name and plan, then each reported window as a full-width meter, tightest first. */
export function UsagePopover({ limits, now }: UsagePopoverProps) {
  const { t } = useTranslation('statusbar');
  const dates = useDates();
  const navigate = useNavigate();
  const mode = usePreferences((state) => state.usageDisplay);
  const setPreferences = usePreferences((state) => state.set);
  const refresh = useCommand('providers.refreshUsage');
  const windows = knownLimits(limits);
  const tone = usageTone(windows[0]?.used ?? 0);
  const readAt = observedAt(limits);

  return (
    <PopoverSection
      title={
        <span className="flex items-center gap-2">
          <ProviderIcon brand={limits.brand} size={16} label={null} />
          {limits.name}
        </span>
      }
      meta={
        limits.plan ? <Badge size="sm">{t('usage.plan', { plan: limits.plan })}</Badge> : undefined
      }
      footer={
        <>
          {windows.length > 0 ? (
            <Tooltip content={mode === 'used' ? t('usage.showRemaining') : t('usage.showUsed')}>
              <IconButton
                size="sm"
                label={mode === 'used' ? t('usage.showRemaining') : t('usage.showUsed')}
                onClick={() =>
                  setPreferences({ usageDisplay: mode === 'used' ? 'remaining' : 'used' })
                }
              >
                <ArrowLeftRight strokeWidth={1.75} />
              </IconButton>
            </Tooltip>
          ) : null}
          <Tooltip content={t('usage.refresh')}>
            <IconButton
              size="sm"
              label={t('usage.refresh')}
              disabled={refresh.state === 'pending'}
              onClick={() => void refresh.run({ connectionId: limits.providerId })}
            >
              <RefreshCw
                strokeWidth={1.75}
                className={cn(refresh.state === 'pending' && 'motion-safe:animate-spin')}
              />
            </IconButton>
          </Tooltip>
          <PopoverClose asChild>
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto"
              icon={<Settings2 strokeWidth={1.75} />}
              onClick={() => navigate('/providers')}
            >
              {t('usage.manage')}
            </Button>
          </PopoverClose>
        </>
      }
      className="flex flex-col gap-3"
    >
      {tone !== 'neutral' ? (
        <p
          className={cn(
            'flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs',
            tone === 'danger'
              ? 'bg-danger-soft text-danger'
              : // Amber text is under 4.5:1 on light; keep the colour in the icon only.
                'bg-warning-soft text-warning light:text-fg light:[&_svg]:text-warning',
          )}
        >
          <TriangleAlert strokeWidth={1.75} className="size-3.5 shrink-0" />
          {tone === 'danger' ? t('usage.critical') : t('usage.warning')}
        </p>
      ) : null}
      {windows.length === 0 ? (
        <p className="text-xs text-fg-muted">{t('usage.unknown')}</p>
      ) : (
        windows.map((window) => <UsageWindowRow key={window.id} window={window} now={now} />)
      )}
      {limits.state === 'stale' && readAt ? (
        <p className="text-xs text-fg-muted tabular">
          {t('usage.asOf', { time: dates.moment(readAt, now) })}
        </p>
      ) : null}
      {refresh.error ? (
        <p role="alert" className="text-xs text-danger">
          {translateMessage(refresh.error.messageRef)}
        </p>
      ) : null}
      <span role="status" className="sr-only">
        {refresh.state === 'saved' ? t('usage.refreshed') : ''}
      </span>
    </PopoverSection>
  );
}

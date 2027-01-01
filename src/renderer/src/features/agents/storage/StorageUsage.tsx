import { Eraser, Package, RefreshCw, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AgentStorage } from '@/domain';
import { ChartLegend } from '@/design-system/charts';
import { Button, IconButton } from '@/design-system/primitives';
import { chartSeries } from '@/design-system/tokens';
import { cn } from '@/shared/lib/cn';
import { formatBytes, formatPercent } from '@/shared/lib/format';
import { formatFromNow } from '../lib/time';
import { storageCategories, storageStatus, usageRatio } from '../lib/storage';

export interface StorageUsageProps {
  storage: AgentStorage;
  agentName: string;
  /** When Koda last counted the files. The numbers are as old as that when a count fails. */
  countedAt: string | null;
  onRecount: () => void;
  onClearCache: () => void;
  onManageArtifacts: () => void;
}

/** Used vs limit, a filled stacked bar by category with its legend, state and cleanup actions. */
export function StorageUsage({
  storage,
  agentName,
  countedAt,
  onRecount,
  onClearCache,
  onManageArtifacts,
}: StorageUsageProps) {
  const { t, i18n } = useTranslation('agents');
  const status = storageStatus(storage);
  const ratio = usageRatio(storage);
  const scale = Math.max(storage.limitBytes ?? 0, storage.usedBytes, 1);
  const colors = storageCategories.map((_, i) => chartSeries[i % chartSeries.length]!);

  return (
    <div className="flex flex-col gap-5 rounded-lg border border-line bg-surface p-4">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <div className="flex flex-col gap-0.5">
          <span className="text-2xl font-semibold tracking-tight tabular">
            {formatBytes(storage.usedBytes)}
          </span>
          <span className="text-sm text-fg-secondary">
            {storage.limitBytes === null
              ? t('storage.noLimitUsed')
              : t('storage.ofLimit', {
                  limit: formatBytes(storage.limitBytes),
                  percent: formatPercent(Math.min(ratio ?? 0, 1)),
                })}
          </span>
        </div>
        {status !== 'ok' ? (
          <span
            className={cn(
              'flex items-center gap-1.5 text-sm font-medium',
              status === 'full' ? 'text-danger' : 'text-warning',
            )}
          >
            <TriangleAlert strokeWidth={1.75} className="size-4" aria-hidden />
            {t(`storage.status.${status}`)}
          </span>
        ) : null}
      </div>

      <div
        role="img"
        aria-label={t('storage.barLabel', {
          used: formatBytes(storage.usedBytes),
          limit:
            storage.limitBytes === null ? t('storage.unlimited') : formatBytes(storage.limitBytes),
        })}
        className={cn(
          'flex h-3 w-full gap-0.5 overflow-hidden rounded-full',
          // The track of an empty bar would read as a full one.
          storage.usedBytes > 0 ? 'bg-track' : 'bg-inset',
        )}
      >
        {storageCategories.map((category, i) => {
          const bytes = storage.breakdown[category];
          return bytes > 0 ? (
            <span
              key={category}
              className="h-full first:rounded-l-full"
              style={{ width: `${(bytes / scale) * 100}%`, background: colors[i] }}
            />
          ) : null;
        })}
      </div>

      {storage.usedBytes > 0 ? (
        <ChartLegend
          className="gap-x-6 gap-y-2"
          items={storageCategories.map((category, i) => ({
            name: t(`storage.categories.${category}`),
            color: colors[i],
            value: formatBytes(storage.breakdown[category]),
          }))}
        />
      ) : null}

      {status === 'full' ? (
        <p className="rounded-md bg-danger-soft px-3 py-2.5 text-sm text-fg">
          {t('storage.fullHint', { name: agentName })}
        </p>
      ) : status === 'near' ? (
        <p className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-fg">
          {t('storage.nearHint', { name: agentName })}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto flex items-center gap-1 text-xs text-fg-muted">
          <IconButton size="xs" label={t('indexing.recount')} onClick={onRecount} className="-ml-1">
            <RefreshCw strokeWidth={1.75} />
          </IconButton>
          <span>
            {[
              countedAt && t('storage.counted', { when: formatFromNow(countedAt, i18n.language) }),
              storage.lastCleanedAt &&
                t('storage.lastCleaned', {
                  when: formatFromNow(storage.lastCleanedAt, i18n.language),
                }),
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </div>
        {storage.breakdown.cache > 0 ? (
          <Button
            size="sm"
            variant="secondary"
            icon={<Eraser strokeWidth={1.75} />}
            onClick={onClearCache}
          >
            {t('storage.clearCache')}
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          icon={<Package strokeWidth={1.75} />}
          onClick={onManageArtifacts}
        >
          {t('storage.manageArtifacts')}
        </Button>
      </div>
    </div>
  );
}

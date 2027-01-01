import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStream, type HostView } from '@/services';
import { formatBytes } from '@/shared/lib/format';

type Metrics = NonNullable<HostView['metrics']>;

/** CPU, memory and free disk. What the host does not report is left out, not shown as zero. */
export function useMetricsText(metrics: Metrics | undefined): string | undefined {
  const { t, i18n } = useTranslation('hosts');
  if (!metrics) return undefined;
  const size = (bytes: number) => formatBytes(bytes, i18n.language);
  const { cpuPct, memUsedBytes, memTotalBytes, diskFreeBytes } = metrics;
  const parts = [
    cpuPct === null ? undefined : t('metrics.cpu', { percent: Math.round(cpuPct) }),
    memUsedBytes === null
      ? undefined
      : memTotalBytes === null
        ? t('metrics.memoryUsed', { used: size(memUsedBytes) })
        : t('metrics.memory', { used: size(memUsedBytes), total: size(memTotalBytes) }),
    diskFreeBytes === null ? undefined : t('metrics.disk', { free: size(diskFreeBytes) }),
  ].filter((part) => part !== undefined);
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

/** Follows a host that is online. The stream ends with this component. */
export function LiveMetrics({ host }: { host: HostView }) {
  const { t } = useTranslation('hosts');
  const [latest, setLatest] = useState<Metrics>();
  useStream('hosts.metrics', { id: host.id as `hst_${string}` }, (frame) => {
    if (frame.type === 'items') setLatest(frame.items.at(-1) as Metrics | undefined);
  });
  const text = useMetricsText(latest ?? host.metrics);
  return <span>{text ?? t('metrics.unknown')}</span>;
}

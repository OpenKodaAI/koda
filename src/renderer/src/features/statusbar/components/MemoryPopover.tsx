import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@/services';
import { formatBytes, formatPercent } from '@/shared/lib/format';
import type { MachineSample } from '../lib/sample';
import { processNameKey } from '../lib/process-names';
import { PopoverSection } from './PopoverSection';

export interface MemoryPopoverProps {
  sample: MachineSample;
  /** Why there is no figure, when there is none. */
  note: string | undefined;
  onOpenChange: (open: boolean) => void;
}

const LARGEST = 6;
const shade = (index: number) => ({ opacity: 1 - index * 0.17 });
const cpu = (value: number | null) => (value === null ? '—' : formatPercent(value / 100));

/** Memory and processor for each group of processes, then the largest processes (L22 §5.3). */
export function MemoryPopover({ sample, note, onOpenChange }: MemoryPopoverProps) {
  const { t } = useTranslation('statusbar');
  const { memoryBytes, processes, cpuPercent, sampledAt } = sample;
  const list = useQuery('status.processes', {});
  const { refetch } = list;
  useEffect(() => {
    void refetch().catch(() => undefined);
  }, [sampledAt, refetch]);
  // Mounted only while the popover is open, and gone with it when the bar hides the item.
  useEffect(() => {
    onOpenChange(true);
    return () => onOpenChange(false);
  }, [onOpenChange]);
  const rows = (processes ?? []).filter((row) => row.bytes > 0);
  const nameOf = (name: string) => {
    const key = processNameKey(name);
    return key ? t(`memory.names.${key}`) : name;
  };
  const largest = memoryBytes === null ? [] : (list.data ?? []).slice(0, LARGEST);

  return (
    <PopoverSection
      title={t('memory.resident')}
      meta={
        memoryBytes === null ? undefined : (
          <span className="text-sm text-fg-muted tabular">
            <span className="font-medium text-fg">{formatBytes(memoryBytes)}</span> ·{' '}
            {t('memory.cpu', { percent: cpu(cpuPercent) })}
          </span>
        )
      }
      className="flex flex-col gap-3"
    >
      {memoryBytes === null ? <p className="text-xs text-fg-muted">{note}</p> : null}
      {memoryBytes !== null && rows.length > 0 ? (
        <div className="flex flex-col gap-2">
          <div aria-hidden className="flex h-1.5 overflow-hidden rounded-full bg-active">
            {rows.map((row, index) => (
              <span
                key={row.category}
                className="h-full border-r border-overlay bg-fg-muted last:border-r-0"
                style={{ width: formatPercent(row.bytes / memoryBytes), ...shade(index) }}
              />
            ))}
          </div>
          <table className="w-full text-xs">
            <thead className="sr-only">
              <tr>
                <th>{t('memory.columns.group')}</th>
                <th>{t('memory.columns.count')}</th>
                <th>{t('memory.columns.cpu')}</th>
                <th>{t('memory.columns.memory')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={row.category} className="text-fg-muted tabular">
                  <td className="py-0.5 whitespace-nowrap text-fg-secondary">
                    <span
                      aria-hidden
                      className="mr-2 inline-block size-2 rounded-xs bg-fg-muted"
                      style={shade(index)}
                    />
                    {t(`memory.process.${row.category}`)}
                  </td>
                  <td className="text-right whitespace-nowrap">
                    <span aria-hidden>{row.count > 1 ? `×${row.count}` : ''}</span>
                    <span className="sr-only">{t('memory.count', { count: row.count })}</span>
                  </td>
                  <td className="w-12 text-right">{cpu(row.cpuPercent)}</td>
                  <td className="w-16 text-right">{formatBytes(row.bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {largest.length > 0 ? (
        <section className="flex flex-col gap-1 border-t border-line pt-2">
          <h4 className="text-2xs font-medium text-fg-muted">{t('memory.largest')}</h4>
          <ul className="flex flex-col">
            {largest.map((row) => (
              <li key={row.pid} className="flex items-center gap-2 py-0.5 text-xs">
                <span className="min-w-0 flex-1 truncate text-fg-secondary">
                  {nameOf(row.name)}
                </span>
                <span className="font-mono text-2xs text-fg-muted tabular">{row.pid}</span>
                <span className="w-16 text-right text-fg-muted tabular">
                  {formatBytes(row.bytes)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </PopoverSection>
  );
}

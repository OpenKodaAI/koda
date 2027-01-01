import { MemoryStick } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatBytes } from '@/shared/lib/format';
import { useDates } from '@/shared/preferences';
import { sampleAt, type MachineSample } from '../lib/sample';
import { MemoryPopover } from './MemoryPopover';
import { Hidden, StatusItem } from './StatusItem';

export interface MemoryItemProps {
  sample: MachineSample;
  now: number;
  open?: boolean;
  /** The Core samples more often while the popover is open. */
  onOpenChange: (open: boolean) => void;
  measure?: boolean;
}

/** `1.2 GB` in use by Koda and what it started; "—" when it is not measured or the sample is old. */
export function MemoryItem({ sample, now, open = false, onOpenChange, measure }: MemoryItemProps) {
  const { t } = useTranslation('statusbar');
  const dates = useDates();
  const current = sampleAt(sample, now, open);
  const note =
    current.memoryBytes !== null
      ? undefined
      : current.sampledAt
        ? t('memory.staleAt', {
            time: dates.moment(current.sampledAt, now),
          })
        : t('memory.unavailable');

  return (
    <StatusItem
      measure={measure}
      align="end"
      description={note}
      tooltip={note}
      popover={<MemoryPopover sample={current} note={note} onOpenChange={onOpenChange} />}
    >
      <MemoryStick strokeWidth={1.75} />
      {measure ? null : <Hidden space="after">{t('memory.title')}</Hidden>}
      <span className="tabular">
        {current.memoryBytes === null ? '—' : formatBytes(current.memoryBytes)}
      </span>
    </StatusItem>
  );
}

import { Activity } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { StatusEntry } from './status-items';
import { StatusItem } from './StatusItem';
import { StatusLayoutContext } from './status-layout';

export interface SystemItemProps {
  /** What this computer and its services do, one row each. */
  entries: StatusEntry[];
  /** Something in the list needs a look: the glyph takes a dot. */
  attention: boolean;
  measure?: boolean;
}

/** One glyph for the machine: memory, terminals, ports, hosts, devices and sync open from it. */
export function SystemItem({ entries, attention, measure }: SystemItemProps) {
  const { t } = useTranslation('statusbar');
  return (
    <StatusItem
      measure={measure}
      align="end"
      iconLabel={attention ? t('system.attention') : t('system.title')}
      tooltip={t('system.title')}
      popover={
        <StatusLayoutContext value="rows">
          <ul className="flex max-h-[min(32rem,70vh)] flex-col gap-px overflow-y-auto p-1.5">
            {entries.map((entry) => (
              <li key={entry.id}>{entry.render()}</li>
            ))}
          </ul>
        </StatusLayoutContext>
      }
    >
      <span className="relative flex">
        <Activity strokeWidth={1.75} />
        {attention ? (
          <span className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-warning-mark ring-2 ring-frame" />
        ) : null}
      </span>
    </StatusItem>
  );
}

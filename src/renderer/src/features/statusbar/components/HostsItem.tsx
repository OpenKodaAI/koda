import { Server } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { StatusSnapshotEntity } from '@/services';
import { HostsPopover } from './HostsPopover';
import { StatusItem } from './StatusItem';

export interface HostsItemProps {
  online: number;
  total: number;
  autonomous: StatusSnapshotEntity['autonomousHosts'];
  now: number;
  measure?: boolean;
}

/** `2 hosts`; the popover shows each host with an online/offline dot. */
export function HostsItem({ online, total, autonomous, now, measure }: HostsItemProps) {
  const { t } = useTranslation('statusbar');

  return (
    <StatusItem
      measure={measure}
      align="end"
      description={t('hosts.label', { online, total })}
      popover={<HostsPopover online={online} total={total} autonomous={autonomous} now={now} />}
    >
      <Server strokeWidth={1.75} />
      <span className="tabular">{t('hosts.short', { count: online })}</span>
    </StatusItem>
  );
}

import { EthernetPort, ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { LOCAL_HOST, useHostName } from '@/features/hosts';
import { useCommand, type StatusSnapshotEntity } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { PopoverSection } from './PopoverSection';
import { Hidden, StatusItem } from './StatusItem';

export interface PortsItemProps {
  /** `null` when the Core cannot list ports (L22 §5.1): "—". */
  ports: StatusSnapshotEntity['ports'];
  measure?: boolean;
}

/** Open ports count; the popover maps each port to its label with an Open action. */
export function PortsItem({ ports, measure }: PortsItemProps) {
  const { t } = useTranslation('statusbar');
  const open = useCommand('status.openPort');
  const nameOf = useHostName();
  // A port of a host is opened through a forward of this computer (L22 §5.7, L24b §5.9).
  const placeOf = (port: number, hostId: string | null) =>
    `${hostId && hostId !== LOCAL_HOST ? nameOf(hostId) : ''}:${port}`;
  const count = ports?.length ?? 0;
  const note = ports === null ? t('memory.unavailable') : undefined;

  return (
    <StatusItem
      measure={measure}
      align="end"
      description={note}
      tooltip={note}
      popover={
        <PopoverSection title={t('ports.title')} className="flex flex-col gap-0.5 px-1.5 pb-1.5">
          {note ? <p className="px-1.5 pb-1 text-xs text-fg-muted">{note}</p> : null}
          {(ports ?? []).map(({ port, label, hostId }) => (
            <div
              key={`${hostId ?? ''}:${label}:${port}`}
              className="flex items-center gap-2 rounded-md px-1.5 py-1 text-xs hover:bg-hover"
            >
              <span className="max-w-40 min-w-12 truncate font-mono text-fg tabular">
                {placeOf(port, hostId)}
              </span>
              <span className="min-w-0 flex-1 truncate text-fg-secondary">{label}</span>
              <Button
                size="sm"
                variant="ghost"
                aria-label={t('ports.openPort', { port: placeOf(port, hostId).replace(/^:/, '') })}
                icon={<ExternalLink strokeWidth={1.75} />}
                onClick={() => void open.run({ port, ...(hostId ? { hostId } : {}) })}
              >
                {t('ports.open')}
              </Button>
            </div>
          ))}
          {open.error ? (
            <p role="alert" className="px-1.5 pb-1 text-xs text-danger">
              {translateMessage(open.error.messageRef)}
            </p>
          ) : null}
        </PopoverSection>
      }
    >
      <EthernetPort strokeWidth={1.75} />
      <span className="tabular">{ports === null ? '—' : count}</span>
      {measure ? null : <Hidden space="before">{t('ports.unit', { count })}</Hidden>}
    </StatusItem>
  );
}

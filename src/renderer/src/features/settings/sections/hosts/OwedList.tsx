import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import type { HostOwedView } from '@/services';
import { OwedFacts } from './OwedFacts';

export interface OwedListProps {
  hosts: HostOwedView[];
  /** Only for a host that nobody reaches, or whose cleanup stopped (L24b §5.23). */
  onAbandon: (host: HostOwedView) => void;
}

/** What is still owed to each host. */
export function OwedList({ hosts, onAbandon }: OwedListProps) {
  const { t } = useTranslation('hosts');
  return (
    <ul className="flex flex-col divide-y divide-line">
      {hosts.map((owed) => (
        <li
          key={owed.hostId}
          aria-label={owed.name}
          className="flex flex-col items-start gap-2 py-3"
        >
          <p className="text-sm text-fg">{owed.name}</p>
          <OwedFacts owed={owed} />
          {owed.reachable && !owed.cleanupError ? null : (
            <Button size="sm" variant="ghost" onClick={() => onAbandon(owed)}>
              {t('owed.abandon', { name: owed.name })}
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

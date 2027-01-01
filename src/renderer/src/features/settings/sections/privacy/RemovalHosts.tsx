import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Checkbox } from '@/design-system/primitives';
import { useQuery, type HostOwedView } from '@/services';
import { AbandonDialog } from '../hosts/AbandonDialog';
import { OwedList } from '../hosts/OwedList';

export interface RemovalHostsProps {
  /** The hosts where Koda is, or was the last time that they answered. */
  names: string[];
  forget: boolean;
  disabled: boolean;
  onForget: (forget: boolean) => void;
}

/** Removing Koda here ends nothing on a host, so a person sees them first (L29 §5.11). */
export function RemovalHosts({ names, forget, disabled, onForget }: RemovalHostsProps) {
  const { t, i18n } = useTranslation('settings');
  const owed = useQuery('hosts.owed', {}).data ?? [];
  const [asked, setAsked] = useState<HostOwedView>();
  const list = new Intl.ListFormat(i18n.language).format(names);
  return (
    <section
      aria-label={t('removal.hosts')}
      className="flex flex-col gap-3 rounded-md border border-line p-3"
    >
      <p>{t('removal.hostsText', { hosts: list })}</p>
      {owed.length > 0 ? <OwedList hosts={owed} onAbandon={setAsked} /> : null}
      <Checkbox
        label={t('removal.forget')}
        description={t('removal.forgetText')}
        checked={forget}
        disabled={disabled}
        onCheckedChange={(value) => onForget(value === true)}
      />
      {asked ? (
        <AbandonDialog
          key={asked.hostId}
          id={asked.hostId}
          name={asked.name}
          onClose={() => setAsked(undefined)}
        />
      ) : null}
    </section>
  );
}

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, type HostOwedView } from '@/services';
import { SettingGroup } from '../../components/SettingGroup';
import { AbandonDialog } from './AbandonDialog';
import { OwedList } from './OwedList';

/** Hosts where something of Koda is left, with the way out when nobody reaches them (L24b §5.23). */
export function OwedHosts() {
  const { t } = useTranslation('hosts');
  const { data } = useQuery('hosts.owed', {});
  const [asked, setAsked] = useState<HostOwedView>();
  if (!data?.length && !asked) return null;
  return (
    <SettingGroup id="owedHosts" description={t('owed.text')}>
      <OwedList hosts={data ?? []} onAbandon={setAsked} />
      {asked ? (
        <AbandonDialog
          key={asked.hostId}
          id={asked.hostId}
          name={asked.name}
          onClose={() => setAsked(undefined)}
        />
      ) : null}
    </SettingGroup>
  );
}

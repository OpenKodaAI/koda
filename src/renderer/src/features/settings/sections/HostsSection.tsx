import { AddHostButton, HostList } from '@/features/hosts';
import { SettingGroup } from '../components/SettingGroup';
import { AbandonDialog } from './hosts/AbandonDialog';
import { AutonomyPanel } from './hosts/AutonomyPanel';
import { HostClis } from './hosts/HostClis';
import { HostTimes } from './hosts/HostTimes';
import { OwedHosts } from './hosts/OwedHosts';
import { ReenableDialog } from './hosts/ReenableDialog';
import { LocalOnly } from '../components/LocalOnly';

/**
 * Settings → Hosts (L24b §9): the computers that Koda reaches over SSH, what is there, and what
 * they do on their own.
 */
export function HostsSection() {
  return (
    <LocalOnly>
      <SettingGroup id="sshHosts" action={<AddHostButton />}>
        <HostList
          autonomy={{
            details: (host) => (
              <>
                <HostClis host={host} />
                <AutonomyPanel host={host} />
              </>
            ),
            reenable: (id, onClose) => <ReenableDialog id={id} onClose={onClose} />,
            giveUp: ({ id, name }, onClose) => (
              <AbandonDialog id={id} name={name} onClose={onClose} />
            ),
          }}
        />
      </SettingGroup>
      <HostTimes />
      <OwedHosts />
    </LocalOnly>
  );
}

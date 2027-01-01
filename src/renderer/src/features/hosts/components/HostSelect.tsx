import { useTranslation } from 'react-i18next';
import { ControlRow, Field, Select } from '@/design-system/primitives';
import { hostState } from '../lib/state';
import { LOCAL_HOST, useHere, useHosts } from '../hooks/use-hosts';
import { HostDot } from './HostDot';

export interface HostSelectProps {
  /** The id of a host; `hst_local` is this computer. */
  value: string;
  onValueChange: (id: string) => void;
  /** Replaces "Run on", for a dialog that asks where a thing is. */
  label?: string;
  /** Replaces the hint, for a dialog where another choice decides the host. */
  hint?: string;
  disabled?: boolean;
  /** One line of a list of settings: the words on the left, the host on the right. */
  row?: boolean;
}

/** "Run on": this computer and the hosts. Nothing is shown while there is only this computer. */
export function HostSelect({
  value,
  onValueChange,
  label,
  hint,
  disabled,
  row = false,
}: HostSelectProps) {
  const { t } = useTranslation('hosts');
  const here = useHere();
  const { hosts } = useHosts();
  const remote = hosts?.filter(({ id }) => id !== LOCAL_HOST) ?? [];
  if (remote.length === 0 && value === LOCAL_HOST) return null;
  const known = value === LOCAL_HOST || remote.some(({ id }) => id === value);
  const picked = remote.find(({ id }) => id === value);
  const note =
    picked && picked.status !== 'online' ? t('runOn.offline', { name: picked.name }) : undefined;
  const title = label ?? t('runOn.label');
  const select = (
    <Select
      variant={row ? 'plain' : 'fill'}
      aria-label={row ? title : undefined}
      value={value}
      onValueChange={onValueChange}
      disabled={disabled}
      options={[
        { value: LOCAL_HOST, label: t('thisComputer', here) },
        ...remote.map((host) => ({
          value: host.id as string,
          label: host.name,
          description: t(`state.${hostState(host)}`),
          icon: <HostDot host={host} />,
        })),
        ...(known ? [] : [{ value, label: t('unknown'), disabled: true }]),
      ]}
    />
  );
  return row ? (
    <ControlRow title={title} description={note ?? hint} control={select} />
  ) : (
    <Field label={title} hint={note ?? hint}>
      {select}
    </Field>
  );
}

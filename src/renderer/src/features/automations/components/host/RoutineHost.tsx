import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, Select } from '@/design-system/primitives';
import { useHosts } from '@/features/hosts';
import type { CoreAutomation } from '@/services';
import { HostPanel } from './HostPanel';

/**
 * A routine always starts from this computer (L18 §1.1), but a host that runs on its own can take
 * it. Nothing is shown while there is no such host.
 */
export function RoutineHost({
  routine,
}: {
  routine: Pick<CoreAutomation, 'id' | 'name' | 'hostInstall'>;
}) {
  const { t } = useTranslation('automations');
  const { hosts } = useHosts();
  const [picked, setPicked] = useState<string>();
  const able = hosts?.filter(({ autonomy }) => autonomy?.enabled) ?? [];
  const install = routine.hostInstall;
  const hostId = install?.hostId ?? picked ?? able[0]?.id;
  if (hostId === undefined) return null;
  return (
    <div className="flex flex-col gap-3">
      {!install && able.length > 1 ? (
        <Field label={t('host.pick')}>
          <Select
            value={hostId}
            onValueChange={setPicked}
            options={able.map(({ id, name }) => ({ value: id, label: name }))}
          />
        </Field>
      ) : null}
      <HostPanel automation={routine} hostId={hostId} />
    </div>
  );
}

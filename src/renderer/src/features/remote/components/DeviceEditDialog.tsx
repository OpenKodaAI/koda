import { useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, Field, Input } from '@/design-system/primitives';
import { useCommand, useQuery, type DeviceView } from '@/services';
import { changedList } from '@/shared/lib/edits';
import { translateMessage } from '@/shared/i18n/translate-message';
import { HOST_SCOPES, type DeviceScope, type Lifetime } from '../lib/text';
import { LifetimeSelect } from './LifetimeSelect';
import { ScopeFields } from './ScopeFields';

export interface DeviceEditDialogProps {
  what: 'rename' | 'access' | 'renew';
  device: DeviceView;
  onClose: () => void;
}

/** The name, the access or the time of a device. */
export function DeviceEditDialog({ what, device, onClose }: DeviceEditDialogProps) {
  const { t } = useTranslation('remote');
  const form = useId();
  const status = useQuery('remote.status', {});
  const update = useCommand('remote.devices.update');
  const renew = useCommand('remote.devices.renew');
  const [name, setName] = useState(device.name);
  const [opened] = useState<DeviceScope[]>(device.scopes);
  const [scopes, setScopes] = useState(opened);
  const [days, setDays] = useState<Lifetime>();
  const lifetime = days === undefined ? (status.data?.deviceLifetimeDays ?? null) : days;
  const command = what === 'renew' ? renew : update;
  const id = device.id as `dev_${string}`;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const done =
      what === 'renew'
        ? await renew.run({ id, days: lifetime })
        : await update.run(
            what === 'rename'
              ? { id, name: name.trim() } // A right that another window took away meanwhile does not come back (R5448).
              : { id, scopes: changedList(opened, scopes, device.scopes) },
          );
    if (done) onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={onClose}
      size="sm"
      busy={command.state === 'pending'}
      title={t(`edit.${what}Title`, { name: device.name })}
      closeLabel={t('common:actions.close')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common:actions.cancel')}
          </Button>
          <Button
            type="submit"
            form={form}
            variant="primary"
            disabled={what === 'rename' && name.trim() === ''}
            loading={command.state === 'pending'}
          >
            {t(`edit.${what}`)}
          </Button>
        </>
      }
    >
      <form
        id={form}
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(event) => void submit(event)}
      >
        {what === 'rename' ? (
          <Field label={t('edit.name')}>
            <Input
              autoComplete="off"
              maxLength={60}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
        ) : null}
        {what === 'access' ? (
          <ScopeFields
            value={scopes}
            {...(device.hostId ? { offered: HOST_SCOPES } : {})}
            onChange={setScopes}
          />
        ) : null}
        {what === 'renew' ? (
          <LifetimeSelect label={t('lifetime.label')} value={lifetime} onChange={setDays} />
        ) : null}
        {command.error ? (
          <p role="alert" className="text-xs text-danger">
            {translateMessage(command.error.messageRef)}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

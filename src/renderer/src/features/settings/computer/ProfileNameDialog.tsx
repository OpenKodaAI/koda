import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, Field, Input } from '@/design-system/primitives';

/** The name of a new or of an existing browser profile. A name that is taken stays in the field. */
export function ProfileNameDialog({
  initial,
  renaming,
  busy,
  onClose,
  onSave,
}: {
  initial: string;
  renaming: boolean;
  busy: boolean;
  onClose: () => void;
  onSave: (name: string) => void;
}) {
  const { t } = useTranslation('settings');
  const form = useId();
  const [name, setName] = useState(initial);
  const value = name.trim();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      size="sm"
      title={t(renaming ? 'computer.profile.renameTitle' : 'computer.profile.addTitle')}
      closeLabel={t('common:actions.close')}
      hideClose
      initialFocus="first"
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t('common:actions.cancel')}
          </Button>
          <Button
            type="submit"
            form={form}
            variant="primary"
            loading={busy}
            disabled={value === '' || value === initial}
          >
            {t(renaming ? 'computer.profile.rename' : 'computer.profile.add')}
          </Button>
        </>
      }
    >
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          if (value !== '' && value !== initial) onSave(value);
        }}
      >
        <Field label={t('computer.profile.name')}>
          <Input
            value={name}
            maxLength={60}
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
      </form>
    </Dialog>
  );
}

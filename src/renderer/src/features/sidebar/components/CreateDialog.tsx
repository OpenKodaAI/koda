import { useTranslation } from 'react-i18next';
import { Dialog } from '@/design-system/primitives';
import { NewChannelForm, NewSessionForm } from '@/features/chat';
import { AddProjectDialog } from '@/features/code';
import { useCreateDialog } from '../lib/create-dialog-store';

/** "New channel", "New conversation on a host" and "Add project" dialogs. */
export function CreateDialog() {
  const { t } = useTranslation('sidebar');
  const kind = useCreateDialog((state) => state.kind);
  const close = useCreateDialog((state) => state.close);
  if (kind === 'project') return <AddProjectDialog onClose={close} />;
  return (
    <Dialog
      open={kind !== null}
      onOpenChange={(open) => !open && close()}
      size="sm"
      title={t(kind === 'session' ? 'dialog.sessionTitle' : 'dialog.channelTitle')}
    >
      {kind === 'session' ? <NewSessionForm onDone={close} /> : null}
      {kind === 'channel' ? <NewChannelForm onDone={close} /> : null}
    </Dialog>
  );
}

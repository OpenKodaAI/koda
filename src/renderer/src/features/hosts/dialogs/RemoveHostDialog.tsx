import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, toast } from '@/design-system/primitives';
import { useCommand, useQuery, type HostOwedView, type HostView } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { CleanupFacts } from '../components/CleanupFacts';
import { LastSync } from '../components/LastSync';

export interface RemoveHostDialogProps {
  host: HostView;
  what: 'archive' | 'forget';
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Deletes what Koda left on a host. "Remove" takes the host out of the list too (L24b §5.23). */
export function RemoveHostDialog({ host, what, open, onOpenChange }: RemoveHostDialogProps) {
  const { t } = useTranslation('hosts');
  const archive = useCommand('hosts.archive');
  const forget = useCommand('hosts.forget');
  const command = what === 'archive' ? archive : forget;
  const { name } = host;
  const owed = useQuery('hosts.owed', { id: host.id as `hst_${string}` }, { enabled: open })
    .data?.[0];
  const [left, setLeft] = useState<HostOwedView>();
  const close = (next: boolean) => {
    if (!next) setLeft(undefined);
    onOpenChange(next);
  };
  const confirm = async () => {
    const id = host.id as `hst_${string}`;
    const done =
      what === 'archive'
        ? await archive
            .run({ id })
            .then((value) => value && { ...value, pending: value.cleanup === 'pending' })
        : await forget.run({ id }).then((value) => value && { ...value, pending: !value.removed });
    if (!done) return;
    const { pending, owed: after } = done;
    const end = after.cleanupError ? 'Stopped' : pending ? 'Owed' : 'Done';
    toast({
      tone: pending ? 'warning' : 'success',
      title: t(`remove.${what}${end}`, { name }),
    });
    // What only the person can do stays on the screen until it was read.
    if (after.cleanupError || after.adminUndo) return setLeft(after);
    onOpenChange(false);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={close}
      size="sm"
      busy={command.state === 'pending'}
      title={t(`remove.${what}Title`, { name })}
      description={left ? undefined : t(`remove.${what}Text`)}
      closeLabel={t('common:actions.close')}
      footer={
        left ? (
          <Button variant="primary" onClick={() => close(false)}>
            {t('common:actions.close')}
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              {t('common:actions.cancel')}
            </Button>
            <Button
              variant="danger"
              loading={command.state === 'pending'}
              onClick={() => void confirm()}
            >
              {t(`remove.${what}`)}
            </Button>
          </>
        )
      }
    >
      {left ? <CleanupFacts owed={left} /> : owed ? <LastSync at={owed.lastSyncAt} /> : null}
      {command.error ? (
        <p role="alert" className="text-xs text-danger">
          {translateMessage(command.error.messageRef)}
        </p>
      ) : null}
    </Dialog>
  );
}

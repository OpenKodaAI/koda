import { useTranslation } from 'react-i18next';
import type { TaskLabel } from '@/domain';
import { ConfirmDialog, toast } from '@/design-system/primitives';
import type { InputOf } from '@/services';
import { changeWorkflow } from '../../store/workflow-commands';

export interface DeleteLabelDialogProps {
  label: TaskLabel | null;
  /** Tasks that carry it; undefined while that is not known. */
  count: number | undefined;
  onClose: () => void;
}

/** Confirms deleting a label, saying how many tasks lose it. */
export function DeleteLabelDialog({ label, count, onClose }: DeleteLabelDialogProps) {
  const { t } = useTranslation('tasks');
  const name = label?.name ?? '';

  return (
    <ConfirmDialog
      open={label !== null}
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={t('workflow.labels.delete.title', { name })}
      description={
        count === undefined
          ? t('workflow.labels.delete.unknown')
          : count
            ? t('workflow.labels.delete.description', { count })
            : t('workflow.labels.delete.unused')
      }
      confirmLabel={t('workflow.labels.delete.confirm')}
      cancelLabel={t('workflow.actions.cancel')}
      onConfirm={async () => {
        if (!label) return;
        const done = await changeWorkflow('workflow.removeLabel', {
          id: label.id as InputOf<'workflow.removeLabel'>['id'],
        });
        if (done) toast({ title: t('workflow.labels.delete.done', { name }), tone: 'success' });
      }}
    />
  );
}

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkflowState } from '@/domain';
import { Button, Dialog, Field, Select, toast } from '@/design-system/primitives';
import type { TaskView } from '@/services';
import { StateGlyph } from '../../components/StateGlyph';
import { useStateName } from '../../lib/use-state-name';
import { statesIn } from '../../lib/workflow';
import { useStates } from '../../store/use-team-workflow';
import { changeWorkflow } from '../../store/workflow-commands';

export interface DeleteStateDialogProps {
  /** The state to delete; `null` keeps the dialog closed. */
  state: WorkflowState | null;
  /** Tasks in it; undefined while that is not known. */
  count: number | undefined;
  onClose: () => void;
}

/**
 * Confirms deleting a state. It always asks where its tasks go (same kind only): one can arrive
 * between the count and the click.
 */
export function DeleteStateDialog({ state, count, onClose }: DeleteStateDialogProps) {
  const { t } = useTranslation('tasks');
  const stateName = useStateName();
  const states = useStates();
  const others = state ? statesIn(states, state.category).filter((s) => s.id !== state.id) : [];
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<string>();
  const target = others.find((s) => s.id === picked) ?? others[0];

  const confirm = async () => {
    if (!state || !target) return;
    setBusy(true);
    const done = await changeWorkflow('workflow.removeState', {
      id: state.id as TaskView['stateId'],
      moveToId: target.id as TaskView['stateId'],
    });
    setBusy(false);
    // Refused: the dialog stays, the reason is in a toast.
    if (!done) return;
    toast({
      title: t('workflow.statuses.delete.done', { name: stateName(state) }),
      description: count
        ? t('workflow.statuses.delete.doneMoved', { count, target: stateName(target) })
        : undefined,
      tone: 'success',
    });
    setPicked(undefined);
    onClose();
  };

  const name = state ? stateName(state) : '';

  return (
    <Dialog
      open={state !== null}
      onOpenChange={(open) => {
        if (open) return;
        setPicked(undefined);
        onClose();
      }}
      size="sm"
      hideClose
      title={t('workflow.statuses.delete.title', { name })}
      description={
        count === undefined
          ? t('workflow.statuses.delete.unknown')
          : count
            ? t('workflow.statuses.delete.description', { count })
            : t('workflow.statuses.delete.empty')
      }
      initialFocus="first"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('workflow.actions.cancel')}
          </Button>
          <Button variant="danger" disabled={busy || !target} onClick={() => void confirm()}>
            {t('workflow.statuses.delete.confirm')}
          </Button>
        </>
      }
    >
      {target ? (
        <Field label={t('workflow.statuses.delete.moveTo')}>
          <Select
            value={target.id}
            onValueChange={setPicked}
            options={others.map((option) => ({
              value: option.id,
              label: stateName(option),
              icon: <StateGlyph state={option} />,
            }))}
          />
        </Field>
      ) : null}
    </Dialog>
  );
}

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Button, Dialog, Field, Input, toast } from '@/design-system/primitives';
import { Mascot } from '@/design-system/mascots';
import { runCommand } from '@/services';
import { useDraft } from '../store/draft-context';

export interface DeleteAgentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Deleting asks for the agent's name, typed exactly. */
export function DeleteAgentDialog({ open, onOpenChange }: DeleteAgentDialogProps) {
  const { t } = useTranslation('agents');
  const agent = useDraft((state) => state.original);
  const navigate = useNavigate();
  const [typed, setTyped] = useState('');
  const matches = typed.trim() === agent.name;

  const close = (next: boolean) => {
    if (!next) setTyped('');
    onOpenChange(next);
  };

  // `agents.delete` (L10 §5.4) checks the typed name again; a refusal is toasted for us.
  const confirm = () => {
    if (!matches) return;
    const typedName = typed;
    void runCommand('agents.delete', { id: agent.coreId, confirmName: typedName }).then(
      () => {
        close(false);
        toast({ tone: 'success', title: t('danger.deleted', { name: agent.name }) });
        void navigate('/agents');
      },
      () => undefined,
    );
  };

  return (
    <Dialog
      open={open}
      onOpenChange={close}
      size="sm"
      title={t('danger.deleteConfirm', { name: agent.name })}
      closeLabel={t('common:actions.close')}
      footer={
        <>
          <Button variant="ghost" onClick={() => close(false)}>
            {t('common:actions.cancel')}
          </Button>
          <Button variant="danger" disabled={!matches} onClick={confirm}>
            {t('danger.deleteAction')}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          confirm();
        }}
      >
        <div className="flex items-center gap-3 rounded-lg bg-danger-soft p-3">
          <Mascot spec={agent.mascot} mood="error" size="lg" animated={open} />
          <p className="text-sm text-fg-secondary">
            {t('danger.deleteConfirmHint', { name: agent.name })}
          </p>
        </div>
        <Field label={t('danger.typeName', { name: agent.name })}>
          <Input
            value={typed}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setTyped(event.target.value)}
            placeholder={agent.name}
          />
        </Field>
      </form>
    </Dialog>
  );
}

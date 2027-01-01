import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, KeyValue } from '@/design-system/primitives';
import { runCommand, type CoreTrigger } from '@/services';
import { useTriggerLabel } from './use-trigger-label';

export interface ConfirmAuthorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  id: string;
  name: string;
  /** All of the text that is confirmed. */
  text: string;
  trigger: CoreTrigger;
}

/**
 * "Review and confirm" (L18 §5.15): the person reads the whole text that an agent wrote and takes
 * it as their own. A trigger that strangers can reach carries the statement of its risk.
 */
export function ConfirmAuthorDialog(props: ConfirmAuthorDialogProps) {
  const { open, onOpenChange, id, name, text, trigger } = props;
  const { t } = useTranslation('automations');
  const triggerLabel = useTriggerLabel();
  const [pending, setPending] = useState(false);
  const patch = { confirmAuthor: true };

  const confirm = async () => {
    setPending(true);
    try {
      await (id.startsWith('rtn_')
        ? runCommand('routines.update', { id: id as `rtn_${string}`, patch })
        : runCommand('automations.update', { id: id as `aut_${string}`, patch }));
      onOpenChange(false);
    } catch {
      // The data layer said why. The text stays open.
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('confirmAuthor.title', { name })}
      description={t('confirmAuthor.description')}
      size="md"
      closeLabel={t('common:actions.close')}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t('common:actions.cancel')}
          </Button>
          <Button variant="primary" loading={pending} onClick={() => void confirm()}>
            {t('confirmAuthor.confirm')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the keyboard scrolls it
          tabIndex={0}
          className="max-h-72 overflow-y-auto rounded-md bg-inset px-3 py-2.5 text-sm leading-6 whitespace-pre-wrap text-fg outline-none focus-visible:outline-2 focus-visible:outline-ring"
        >
          {text}
        </p>
        <KeyValue
          items={[
            { label: t('form.when'), value: triggerLabel({ trigger }) },
            ...(trigger.kind !== 'schedule' && trigger.filter
              ? [
                  {
                    label: t('form.filter'),
                    value: <span className="font-mono">{trigger.filter}</span>,
                  },
                ]
              : []),
          ]}
        />
        {trigger.kind === 'schedule' ? null : (
          <p className="text-sm text-fg-secondary">{t('confirm_inbound_risk')}</p>
        )}
      </div>
    </Dialog>
  );
}

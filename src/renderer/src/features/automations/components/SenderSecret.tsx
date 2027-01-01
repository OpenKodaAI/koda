import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Field, Input, toast } from '@/design-system/primitives';
import {
  runCommand,
  submitWebhookSecret,
  type CoreAutomation,
  type HookScheme,
  type SecretFormId,
} from '@/services';

export interface SenderSecretProps {
  automationId: CoreAutomation['id'];
  scheme: HookScheme;
}

/** "Use the sender's secret" of an automation's own webhook. */
export function SenderSecret({ automationId, scheme }: SenderSecretProps) {
  return (
    <VendorSecret
      ownerId={automationId}
      claim={(secretFormId) =>
        runCommand('automations.setWebhookSecret', { id: automationId, secretFormId, scheme })
      }
    />
  );
}

export interface VendorSecretProps {
  /** The automation or the subscription that the secret is for. */
  ownerId: string;
  claim: (form: SecretFormId) => Promise<unknown>;
}

/** The value goes through a Secure Form, never into the page's state. */
export function VendorSecret({ ownerId, claim }: VendorSecretProps) {
  const { t } = useTranslation('automations');
  const id = useId();
  // The value is read once from the field: a rendered state would keep it in memory.
  const field = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);

  if (!open)
    return (
      <Button size="sm" variant="ghost" className="self-start" onClick={() => setOpen(true)}>
        {t('form.senderSecret')}
      </Button>
    );

  const save = async () => {
    const value = field.current?.value;
    if (!value || pending) return;
    setPending(true);
    try {
      await claim(await submitWebhookSecret(value, ownerId));
      setOpen(false);
      toast({ title: t('toast.secretSaved'), tone: 'success' });
    } catch {
      // The data layer said why; the typed value stays in the field.
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="flex items-end gap-2">
      <Field
        label={t('form.senderSecret')}
        hint={t('form.senderSecretHint')}
        htmlFor={id}
        className="flex-1"
      >
        <Input
          id={id}
          ref={field}
          type="password"
          autoComplete="off"
          autoFocus
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            // The field may sit in the form of a dialog, which must not be sent by this.
            event.preventDefault();
            void save();
          }}
        />
      </Field>
      <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
        {t('common:actions.cancel')}
      </Button>
      <Button size="sm" loading={pending} onClick={() => void save()}>
        {t('form.saveSecret')}
      </Button>
    </div>
  );
}

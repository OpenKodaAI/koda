import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, Field, Input } from '@/design-system/primitives';
import { TEMPLATE_NAME_MAX } from '../store/templates-store';
import { useTemplates } from '../store/use-templates';

export interface TemplateNameDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  /** Prefilled name (the agent's name, or the template's current one). */
  initialName: string;
  confirmLabel: string;
  /** The template being renamed, so its own name does not count as taken. */
  ignoreId?: string;
  onSubmit: (name: string) => void;
}

/** Asks for a template name: required, and not one of the user's other templates. */
export function TemplateNameDialog({
  open,
  onOpenChange,
  title,
  description,
  initialName,
  confirmLabel,
  ignoreId,
  onSubmit,
}: TemplateNameDialogProps) {
  const { t } = useTranslation('agents');
  const templates = useTemplates();
  const [name, setName] = useState(initialName);
  const [touched, setTouched] = useState(false);
  // Start from the prefilled name every time the dialog opens.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setName(initialName);
      setTouched(false);
    }
  }

  const trimmed = name.trim();
  const taken = (templates.data ?? []).some(
    (item) => item.id !== ignoreId && item.name.trim().toLowerCase() === trimmed.toLowerCase(),
  );
  const error = !trimmed ? 'nameRequired' : taken ? 'nameTaken' : null;

  const submit = () => {
    setTouched(true);
    if (error) return;
    onSubmit(trimmed);
    onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      title={title}
      description={description}
      closeLabel={t('common:actions.close')}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t('common:actions.cancel')}
          </Button>
          <Button variant="primary" disabled={touched && error !== null} onClick={submit}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Field
          label={t('templates.nameLabel')}
          error={(touched || taken) && error ? t(`templates.${error}`) : undefined}
        >
          <Input
            value={name}
            maxLength={TEMPLATE_NAME_MAX}
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
            onFocus={(event) => event.currentTarget.select()}
          />
        </Field>
      </form>
    </Dialog>
  );
}

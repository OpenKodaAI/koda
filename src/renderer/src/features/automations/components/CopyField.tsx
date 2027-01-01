import { Copy } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Field, IconButton, Input, toast } from '@/design-system/primitives';

export interface CopyFieldProps {
  id: string;
  label: string;
  value: string;
  hint?: string;
}

/** A value of the Core to paste somewhere else. */
export function CopyField({ id, label, value, hint }: CopyFieldProps) {
  const { t } = useTranslation('automations');
  const copy = () => {
    void navigator.clipboard?.writeText(value);
    toast({ title: t('toast.copied'), tone: 'success', duration: 2000 });
  };
  return (
    <Field label={label} hint={hint} htmlFor={id}>
      <Input
        id={id}
        readOnly
        value={value}
        className="font-mono text-xs"
        onFocus={(event) => event.currentTarget.select()}
        trailing={
          <IconButton
            label={t('form.copyOf', { name: label })}
            size="sm"
            onClick={copy}
            className="-mr-1.5"
          >
            <Copy strokeWidth={1.75} />
          </IconButton>
        }
      />
    </Field>
  );
}

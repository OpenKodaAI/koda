import type { FormField as FormFieldSpec } from '@/domain';
import {
  Checkbox,
  Field,
  Input,
  RadioGroup,
  Select,
  Switch,
  Textarea,
} from '@/design-system/primitives';
import { useNarrowWindow } from '@/shared/hooks/use-window-width';
import { cn } from '@/shared/lib/cn';
import { useBlocksT } from '../use-blocks-t';
import type { FieldValue } from './form-values';

export interface FormFieldProps {
  field: FormFieldSpec;
  /** DOM id of the control, used to focus the first invalid field. */
  id: string;
  value: FieldValue;
  error?: string;
  onChange: (value: FieldValue) => void;
}

/** One form field of any kind, with label, help and validation message. */
export function FormField({ field, id, value, error, onChange }: FormFieldProps) {
  const { t } = useBlocksT();
  const narrow = useNarrowWindow();
  const options = field.options ?? [];
  const optional = !field.required && field.kind !== 'toggle';

  if (field.kind === 'toggle') {
    return (
      <div className="flex min-h-9 items-center justify-between gap-4">
        <div className="flex flex-col">
          <label htmlFor={id} className="text-sm font-medium text-fg-secondary">
            {field.label}
          </label>
          {field.help ? <p className="text-xs text-fg-muted">{field.help}</p> : null}
        </div>
        <Switch id={id} checked={Boolean(value)} onCheckedChange={(next) => onChange(next)} />
      </div>
    );
  }

  if (field.kind === 'radio' || field.kind === 'checkbox') {
    const list = Array.isArray(value) ? value : [];
    return (
      <fieldset
        id={id}
        className="flex flex-col gap-1.5"
        aria-invalid={Boolean(error) || undefined}
      >
        <legend className="mb-1.5 flex w-full items-baseline justify-between text-sm font-medium text-fg-secondary">
          {field.label}
          {optional ? (
            <span className="text-xs font-normal text-fg-muted">{t('form.optional')}</span>
          ) : null}
        </legend>
        {field.kind === 'radio' ? (
          <RadioGroup
            variant="card"
            orientation={options.length <= 3 && !narrow ? 'horizontal' : 'vertical'}
            aria-label={field.label}
            value={typeof value === 'string' ? value : undefined}
            onValueChange={(next) => onChange(next)}
            options={options}
            className={cn(error && '[&>label]:border-danger-line')}
          />
        ) : (
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {options.map((option) => (
              <Checkbox
                key={option.value}
                label={option.label}
                description={option.description}
                checked={list.includes(option.value)}
                onCheckedChange={(checked) =>
                  onChange(
                    checked
                      ? [...list, option.value]
                      : list.filter((item) => item !== option.value),
                  )
                }
              />
            ))}
          </div>
        )}
        {error || field.help ? (
          <p
            className={cn('text-xs', error ? 'text-danger' : 'text-fg-muted')}
            role={error ? 'alert' : undefined}
          >
            {error ?? field.help}
          </p>
        ) : null}
      </fieldset>
    );
  }

  return (
    <Field
      label={field.label}
      hint={field.help}
      error={error}
      optional={optional}
      optionalLabel={t('form.optional')}
      htmlFor={id}
    >
      {field.kind === 'textarea' ? (
        <Textarea
          id={id}
          autoGrow
          minRows={narrow ? 2 : 3}
          maxRows={8}
          placeholder={field.placeholder}
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : field.kind === 'select' ? (
        <Select
          id={id}
          options={options}
          placeholder={field.placeholder ?? t('form.choose')}
          value={typeof value === 'string' && value ? value : undefined}
          onValueChange={(next) => onChange(next)}
        />
      ) : (
        <Input
          id={id}
          type={
            field.kind === 'number'
              ? 'number'
              : field.kind === 'date'
                ? field.dateTime
                  ? 'datetime-local'
                  : 'date'
                : field.kind === 'secret'
                  ? 'password'
                  : 'text'
          }
          autoComplete={field.kind === 'secret' ? 'off' : undefined}
          spellCheck={field.kind === 'secret' ? false : undefined}
          placeholder={field.placeholder}
          className={field.kind === 'date' && !value ? 'text-fg-muted' : undefined}
          containerClassName={
            field.kind === 'number' || field.kind === 'date' ? 'max-w-48' : undefined
          }
          value={value === undefined ? '' : String(value)}
          onChange={(event) =>
            onChange(
              field.kind === 'number'
                ? event.target.value === ''
                  ? undefined
                  : Number(event.target.value)
                : event.target.value,
            )
          }
        />
      )}
    </Field>
  );
}

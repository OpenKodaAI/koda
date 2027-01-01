import { useTranslation } from 'react-i18next';
import { Field, Input, Textarea } from '@/design-system/primitives';
import { NAME_MAX, type CreationForm, type FormErrors } from '../lib/creation';

export interface AgentLinesProps {
  form: CreationForm;
  /** The role it gets when none is written: shown in its place. */
  role: string;
  errors: FormErrors;
  onChange: (changes: Partial<CreationForm>) => void;
}

/** Who it is and what it does: the only thing that a new agent needs to be told. */
export function AgentLines({ form, role, errors, onChange }: AgentLinesProps) {
  const { t } = useTranslation('agents');
  const error = (key: keyof CreationForm) =>
    errors[key] ? t(`create.errors.${errors[key]}`) : undefined;
  return (
    <div className="flex w-full flex-col gap-6">
      <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
        <Field label={t('identity.name')} error={error('name')}>
          <Input
            size="lg"
            value={form.name}
            maxLength={NAME_MAX + 8}
            autoComplete="off"
            onChange={(event) => onChange({ name: event.target.value })}
          />
        </Field>
        <Field label={t('identity.role')}>
          <Input
            size="lg"
            value={form.role}
            maxLength={64}
            autoComplete="off"
            placeholder={form.description.trim() ? role : t('identity.rolePlaceholder')}
            onChange={(event) => onChange({ role: event.target.value })}
          />
        </Field>
      </div>
      <Field label={t('create.what')} error={error('description')}>
        <Textarea
          autoGrow
          autoFocus
          minRows={2}
          value={form.description}
          placeholder={t('create.whatPlaceholder')}
          className="text-base"
          onChange={(event) => onChange({ description: event.target.value })}
        />
      </Field>
    </div>
  );
}

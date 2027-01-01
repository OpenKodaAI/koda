import { useTranslation } from 'react-i18next';
import { Field, Select } from '@/design-system/primitives';
import { lifetimes, type Lifetime } from '../lib/text';

const NEVER = 'never';

interface LifetimeChoiceProps {
  label: string;
  value: Lifetime;
  onChange: (days: Lifetime) => void;
}
/** When a connection ends by itself. Never is the first choice. */
export function LifetimeChoice({ label, value, onChange }: LifetimeChoiceProps) {
  const { t } = useTranslation('remote');
  return (
    <Select
      aria-label={label}
      value={value === null ? NEVER : String(value)}
      onValueChange={(days) => onChange(days === NEVER ? null : Number(days))}
      options={lifetimes(value).map((count) =>
        count === null
          ? { value: NEVER, label: t('lifetime.never') }
          : { value: String(count), label: t('lifetime.after', { count }) },
      )}
    />
  );
}

/** The same choice as a field of a dialog. */
export function LifetimeSelect(props: LifetimeChoiceProps) {
  return (
    <Field label={props.label}>
      <LifetimeChoice {...props} />
    </Field>
  );
}

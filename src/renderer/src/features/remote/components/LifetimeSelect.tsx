import { useTranslation } from 'react-i18next';
import { Field, Select } from '@/design-system/primitives';
import { lifetimes } from '../lib/text';

export interface LifetimeSelectProps {
  label: string;
  value: number;
  onChange: (days: number) => void;
}
export function LifetimeSelect({ label, value, onChange }: LifetimeSelectProps) {
  const { t } = useTranslation('remote');
  return (
    <Field label={label}>
      <Select
        value={String(value)}
        onValueChange={(days) => onChange(Number(days))}
        options={lifetimes(value).map((count) => ({
          value: String(count),
          label: t('days', { count }),
        }))}
      />
    </Field>
  );
}
